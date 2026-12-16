// Quick capture (⌘⇧N): drop a thought into the Notes inbox as a fleeting note.
// The first line becomes the title; the rest becomes the body.
import { createSignal } from "solid-js";
import { api } from "../lib/api";
import { bump, fail, openNote, setCaptureOpen, toast } from "../lib/store";
import { Modal } from "./ui";
import { tabIndent } from "../lib/tabIndent";

export default function Capture() {
  const [text, setText] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const save = async (open = false) => {
    const t = text().trim();
    if (!t) return setCaptureOpen(false);
    const [first, ...rest] = t.split("\n");
    const title = first.length > 80 ? first.slice(0, 77).trimEnd() + "…" : first;
    const body = first.length > 80 ? t : rest.join("\n").trim();
    setBusy(true);
    try {
      const n = await api.noteCreate(title, "fleeting", body ? body + "\n" : "");
      bump();
      setCaptureOpen(false);
      if (open) openNote(n.path, "inbox");
      else toast("Captured to the Notes inbox");
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal title="✦ Quick capture" onClose={() => setCaptureOpen(false)} width={520} class="capture-box">
      <textarea
        ref={(el) => queueMicrotask(() => el.focus())}
        placeholder={"What's on your mind?\nFirst line becomes the title."}
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => { tabIndent(e); if (e.key === "Enter" && e.metaKey) { e.preventDefault(); save(e.shiftKey); } }}
      />
      <div class="foot">
        <span class="faint" style={{ "font-size": "12px" }}><kbd>⌘↩</kbd> save · <kbd>⇧⌘↩</kbd> save and open</span>
        <button class="btn spacer" disabled={busy()} onClick={() => save(true)}>Save & open</button>
        <button class="btn pri" disabled={busy()} onClick={() => save()}>Save to inbox</button>
      </div>
    </Modal>
  );
}
