// The page shown when no note is open: how the system works, and a random note to rediscover.
import { createResource, Show } from "solid-js";
import { api } from "../../lib/api";
import { dataVersion, openNote } from "../../lib/store";
import { G } from "../../components/Icon";

export function NotesHome(p: { onNew: () => void }) {
  const [random, { refetch }] = createResource(dataVersion, () => api.noteRandom());
  return (
    <div class="editor-inner notes-home">
      <h2>Your second brain</h2>
      <p>Write one idea per note, in your own words, and link it to the notes it relates to. Over time the links matter more than the folders.</p>
      <div class="steps">
        <div><b>1 — Capture</b>Press <kbd>⌘⇧N</kbd> anywhere to drop a thought in the Inbox.</div>
        <div><b>2 — Process</b>Turn inbox items into permanent notes, or delete them.</div>
        <div><b>3 — Connect</b>Type <kbd>[[</kbd> to link notes, journal days and habits.</div>
      </div>
      <Show when={random()}>
        {(r) => (
          <div class="card" style={{ padding: "14px", "margin-top": "18px" }}>
            <div class="card-h"><G c="✦" /> Rediscover<button class="more icon-btn" onClick={refetch} title="Another"><G c="↻" /></button></div>
            <div role="button" tabindex="0" class="li" onClick={() => openNote(r().path)}>
              <div class="t">{r().title}</div><div class="x">{r().excerpt}</div>
            </div>
          </div>
        )}
      </Show>
      <button class="btn pri" style={{ "margin-top": "18px" }} onClick={p.onNew}><G c="＋" /> New note</button>
    </div>
  );
}
