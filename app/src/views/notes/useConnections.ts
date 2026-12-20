// What the right-hand column shows about the open note: earlier thoughts like it, links in,
// unlinked mentions, the local graph, its sequence and notes that share words.
import { createEffect, createResource, createSignal, on, onCleanup } from "solid-js";
import { api, type Note } from "../../lib/api";
import { dataVersion } from "../../lib/store";
import { ideas, useIdeas } from "../../lib/ideas";

export function useConnections(note: () => Note | null) {
  useIdeas();
  // re-ask a moment after typing stops, so the list follows what you write
  const [relKey, setRelKey] = createSignal<{ path: string; body: string } | null>(null);
  let relTimer: number | undefined;
  createEffect(on(() => [note()?.path, note()?.body, ideas()?.state] as const, ([p, b, st]) => {
    clearTimeout(relTimer);
    if (!p || st !== "ready") return;
    relTimer = window.setTimeout(() => setRelKey({ path: p, body: b ?? "" }), relKey()?.path === p ? 1500 : 0);
  }));
  onCleanup(() => clearTimeout(relTimer));
  // a failed lookup shows as "nothing close" instead of breaking the page
  const [echoes] = createResource(relKey, (k) => api.ideasRelatedNote(k.path, k.body).catch((e) => { console.error(e); return []; }));
  const pathKey = () => (note() ? `${note()!.path}|${dataVersion()}` : null);
  const [backlinks] = createResource(pathKey, (k) => api.backlinks(k.split("|")[0]));
  const [unlinked] = createResource(pathKey, (k) => api.noteUnlinked(k.split("|")[0]));
  const [graph] = createResource(pathKey, (k) => api.noteGraph(k.split("|")[0], 2));
  const [sequence] = createResource(pathKey, (k) => api.noteSequence(k.split("|")[0]));
  const [related] = createResource(pathKey, (k) => api.noteRelated(k.split("|")[0]));
  return { relKey, setRelKey, echoes, pathKey, backlinks, unlinked, graph, sequence, related };
}
