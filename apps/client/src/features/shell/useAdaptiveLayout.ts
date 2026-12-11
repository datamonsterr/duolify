import { useSyncExternalStore } from "react";

const mobileQuery = "(width < 48rem)";
// The support rail needs 224px sidebar + 280px rail + a readable main column.
const railQuery = "(width >= 75rem)";

function useMedia(media: string) {
  return useSyncExternalStore(
    (callback) => {
      const list = window.matchMedia?.(media);
      list?.addEventListener("change", callback);
      return () => list?.removeEventListener("change", callback);
    },
    () => window.matchMedia?.(media).matches ?? false,
    () => false,
  );
}

export const useMobileLayout = (layoutQuery = mobileQuery) =>
  useMedia(layoutQuery);
export const useRailLayout = () => useMedia(railQuery);
