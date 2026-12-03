import { useCallback, useEffect, useMemo, useState } from "react";
import { session } from "../../accounts/session";
import { trackBuilderResumed } from "./analytics";
import {
  createBuilderSessionStore,
  type BuilderSession,
  type BuilderSessionRequest,
  type BuilderStepName,
} from "./api";

const request: BuilderSessionRequest = (path, method, body, headers) =>
  session.request(path, method, body, headers);

/** Resume only after fetching the canonical snapshot. A failed network read may
 * expose a recovery copy; pending answers remain separate from accepted state. */
export function useBuilderSession(owner: string, sessionId: string) {
  const store = useMemo(
    () => createBuilderSessionStore({ owner, sessionId, request }),
    [owner, sessionId],
  );
  const [state, setState] = useState<{
    store: typeof store;
    ready: boolean;
    session: BuilderSession | null;
    error: unknown;
    pendingAnswers: Record<string, unknown>;
  }>({ store, ready: false, session: null, error: null, pendingAnswers: {} });
  const publish = useCallback(
    (error: unknown = null) => {
      setState({
        store,
        ready: true,
        session: store.current(),
        error,
        pendingAnswers: store.pendingAnswers(),
      });
    },
    [store],
  );
  useEffect(() => {
    let live = true;
    const resume = () => {
      void store
        .load()
        .then(() => store.flush())
        .then(
          () => {
            if (live) {
              const loaded = store.current();
              if (loaded) trackBuilderResumed(loaded);
              publish();
            }
          },
          (error) => {
            if (live) publish(error);
          },
        );
    };
    resume();
    window.addEventListener("online", resume);
    return () => {
      live = false;
      window.removeEventListener("online", resume);
    };
  }, [store, publish]);
  const save = useCallback(
    async (answers: Record<string, unknown>, detail?: string) => {
      const saving = store.save(answers, detail);
      if (detail !== undefined) {
        const pendingAnswers = store.pendingAnswers();
        setState((previous) =>
          previous.store === store ? { ...previous, pendingAnswers } : previous,
        );
      }
      try {
        const saved = await saving;
        publish();
        return saved;
      } catch (error) {
        publish(error);
        throw error;
      }
    },
    [store, publish],
  );
  const step = useCallback(
    async (name: BuilderStepName, body?: unknown) => {
      try {
        const saved = await store.step(name, body);
        publish();
        return saved;
      } catch (error) {
        publish(error);
        throw error;
      }
    },
    [store, publish],
  );
  const select = useCallback(
    async (versionId: string) => {
      try {
        const saved = await store.select(versionId);
        publish();
        return saved;
      } catch (error) {
        publish(error);
        throw error;
      }
    },
    [store, publish],
  );
  /** Re-read the canonical snapshot, for example while a job publishes its progress. */
  const refresh = useCallback(async () => {
    try {
      await store.load();
      publish();
    } catch {
      /* The next poll tries again; the last snapshot stays on screen. */
    }
  }, [store, publish]);
  return {
    ready: state.store === store && state.ready,
    session: state.store === store ? state.session : null,
    error: state.store === store ? state.error : null,
    pendingAnswers: state.store === store ? state.pendingAnswers : {},
    save,
    step,
    select,
    refresh,
  };
}
