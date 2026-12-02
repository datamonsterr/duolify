// Kept apart from api.ts so sign-out can clear recovery copies without pulling the
// whole session store into the first-load chunk.
export const prefix = "duolify.builder-session.v1:";
export const memory = new Map<string, unknown>();
export function clearBuilderSessionRecovery() {
  memory.clear();
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(prefix)) localStorage.removeItem(key);
  } catch {
    /* Denied storage contains no usable recovery copy. */
  }
}
