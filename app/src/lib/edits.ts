// The table and an open record panel can each hold an edit of the same field that isn't on disk
// yet. The one typed last wins: an older one must not be written (or retried) over it.

let count = 0;
const latest = new Map<string, number>();

export function editLog() {
  const mine = new Map<string, number>();
  const at = (path: string, key: string) => `${path}\n${key}`;
  return {
    typed(path: string, key: string) {
      mine.set(at(path, key), ++count);
      latest.set(at(path, key), count);
    },
    /** Take out of `patch` whatever was typed again elsewhere since. True if anything was. */
    prune(path: string, patch: Record<string, unknown>) {
      let dropped = false;
      for (const key of Object.keys(patch)) {
        if (latest.get(at(path, key)) !== mine.get(at(path, key))) { delete patch[key]; dropped = true; }
      }
      return dropped;
    },
  };
}
