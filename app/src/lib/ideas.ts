// The idea engine's state, shared by every page that shows "Thought this
// before" so turning it on in one place shows everywhere.
import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { api, type IdeasStatus } from "./api";
import { fail } from "./store";

const [ideas, setIdeas] = createSignal<IdeasStatus | null>(null);
export { ideas };

const poll = async () => {
  try { setIdeas(await api.ideasStatus()); } catch { /* no vault open */ }
};

/** Call inside a page: reads the state now and keeps reading it while the
 *  model loads or entries are being read. */
export function useIdeas() {
  let t: number | undefined;
  createEffect(on(() => ideas()?.state, (st) => {
    clearInterval(t);
    if (st === "loading" || st === "indexing") t = window.setInterval(poll, 1200);
  }));
  onMount(poll);
  onCleanup(() => clearInterval(t));
}

export const turnOnIdeas = async () => {
  try {
    await api.ideasStart();
    setIdeas({ ...(ideas() ?? { done: 0, total: 0, error: "" }), enabled: true, state: "loading" });
  } catch (err) { fail(err); }
};

export const ideasReady = () => ideas()?.state === "ready";
export const closeness = (score: number) => (score >= 0.55 ? "very close" : score >= 0.42 ? "close" : "related");
