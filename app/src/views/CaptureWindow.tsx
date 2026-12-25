// The floating quick-capture window opened by the global shortcut (default ⇧⌘Space),
// from any app. Saves to the Notes inbox or appends a line to today's journal.
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import { api } from "../lib/api";
import { today } from "../lib/dates";
import { applyTheme } from "../lib/store";
import { G } from "../components/Icon";
import { tabIndent } from "../lib/tabIndent";

type Dest = "inbox" | "journal";

export default function CaptureWindow() {
  // unsent text is kept until it is saved, even if the app is quit meanwhile
  const DRAFT = "cp-capture-draft";
  const [text, setText] = createSignal(localStorage.getItem(DRAFT) ?? "");
  createEffect(() => (text() ? localStorage.setItem(DRAFT, text()) : localStorage.removeItem(DRAFT)));
  const [dest, setDest] = createSignal<Dest>((localStorage.getItem("cp-capture-dest") as Dest) || "inbox");
  const [msg, setMsg] = createSignal<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = createSignal(false);
  let area!: HTMLTextAreaElement;

  // (the text is cleared once it has been saved; until then it stays, however often the window comes back)
  const reset = () => {
    setMsg(null);
    applyTheme();
    setTimeout(() => area?.focus(), 30);
  };
  const close = () => api.captureClose();
  const pick = (d: Dest) => { setDest(d); localStorage.setItem("cp-capture-dest", d); area.focus(); };

  const save = async () => {
    if (busy()) return;
    const t = text().trim();
    if (!t) return close();
    setBusy(true);
    try {
      if (dest() === "journal") {
        await api.journalAppend(today(), t);
      } else {
        const [first, ...rest] = t.split("\n");
        const title = first.length > 80 ? first.slice(0, 77).trimEnd() + "…" : first;
        const body = first.length > 80 ? t : rest.join("\n").trim();
        await api.noteCreate(title, "fleeting", body ? body + "\n" : "");
      }
      setMsg({ text: dest() === "journal" ? "Added to today's journal ✓" : "Saved to the Notes inbox ✓" });
      setText("");
      setTimeout(close, 450);
    } catch (e) {
      const s = String(e);
      setMsg({ text: s.includes("No vault") ? "Open Commonplace and choose a vault first." : s, error: true });
    } finally { setBusy(false); }
  };

  onMount(async () => {
    reset();
    const un = await listen("capture-open", reset);
    onCleanup(un);
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    if (e.key === "Enter" && e.metaKey) { e.preventDefault(); save(); }
    if (e.metaKey && e.key === "1") { e.preventDefault(); pick("inbox"); }
    if (e.metaKey && e.key === "2") { e.preventDefault(); pick("journal"); }
  };

  return (
    <div class="capwin" onKeyDown={onKey}>
      <div class="capwin-top" data-tauri-drag-region>
        <span data-tauri-drag-region><G c="✦" /> Quick capture</span>
        <div class="seg">
          <button class={dest() === "inbox" ? "on" : ""} onClick={() => pick("inbox")} title="⌘1"><G c="📥" /> Notes inbox</button>
          <button class={dest() === "journal" ? "on" : ""} onClick={() => pick("journal")} title="⌘2"><G c="✎" /> Today's journal</button>
        </div>
      </div>
      <textarea
        readOnly={busy()} ref={area} value={text()} onInput={(e) => setText(e.currentTarget.value)} onKeyDown={tabIndent}
        placeholder={dest() === "inbox" ? "An idea, a thought, a link…\nFirst line becomes the title." : "What's happening? It's added to today's entry with the time."} />
      <div class="capwin-foot">
        <Show when={msg()} fallback={<span class="faint"><kbd>⌘↩</kbd> save — <kbd>esc</kbd> close</span>}>
          <span style={{ color: msg()!.error ? "var(--rose)" : "var(--green)" }}>{msg()!.text}</span>
        </Show>
        <button class="btn pri" disabled={busy()} onClick={save}>Save</button>
      </div>
    </div>
  );
}
