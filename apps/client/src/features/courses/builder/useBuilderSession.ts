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
  }>({ store, ready: false, session: null, error: null });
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
              setState({
                store,
                ready: true,
                session: loaded,
                error: null,
              });
            }
          },
          (error) => {
            if (live)
              setState({ store, ready: true, session: store.current(), error });
          },
        );
    };
    resume();
    window.addEventListener("online", resume);
    return () => {
      live = false;
      window.removeEventListener("online", resume);
    };
  }, [store]);
  const save = useCallback(
    async (answers: Record<string, unknown>) => {
      try {
        const saved = await store.save(answers);
        setState({ store, ready: true, session: saved, error: null });
        return saved;
      } catch (error) {
        setState({ store, ready: true, session: store.current(), error });
        throw error;
      }
    },
    [store],
  );
  const step = useCallback(
    async (name: BuilderStepName, body?: unknown) => {
      try {
        const saved = await store.step(name, body);
        setState({ store, ready: true, session: saved, error: null });
        return saved;
      } catch (error) {
        setState({ store, ready: true, session: store.current(), error });
        throw error;
      }
    },
    [store],
  );
  const select = useCallback(
    async (versionId: string) => {
      try {
        const saved = await store.select(versionId);
        setState({ store, ready: true, session: saved, error: null });
        return saved;
      } catch (error) {
        setState({ store, ready: true, session: store.current(), error });
        throw error;
      }
    },
    [store],
  );
  /** Re-read the canonical snapshot, for example while a job publishes its progress. */
  const refresh = useCallback(async () => {
    try {
      const head = await store.load();
      setState({ store, ready: true, session: head, error: null });
    } catch {
      /* The next poll tries again; the last snapshot stays on screen. */
    }
  }, [store]);
  return {
    ready: state.store === store && state.ready,
    session: state.store === store ? state.session : null,
    error: state.store === store ? state.error : null,
    pendingAnswers: store.pendingAnswers(),
    save,
    step,
    select,
    refresh,
  };
}
