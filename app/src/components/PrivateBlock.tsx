// A private toggle list: its title shows, what's inside is ciphertext until the vault is unlocked.
// What is typed inside goes into an editor of its own and reaches the page only as ciphertext, so
// plain text never lands in the file, the search index or the page's undo history.
import { createEffect, createSignal, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { render } from "solid-js/web";
import { Lock, Trash2 } from "lucide-solid";
import { EditorState, type Extension, Prec, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { api } from "../lib/api";
import { renderMarkdown } from "../lib/reader";
import { fail, guardLeaving, toast } from "../lib/store";
import { ensureUnlocked, lockInfo } from "./LockUI";
import { ask } from "./Dialog";

/** What an editable block needs from the page it sits in. */
export interface Place {
  /** Put a new title or ciphertext on the block's own lines. False if the block is gone. */
  write: (next: { title?: string; sealed?: string }) => boolean;
  remove: () => void;
  /** The editor for what's inside: the page's kind of writing, saving nothing itself. */
  editor: (onChange: (text: string) => void) => Extension;
  resized: () => void;
  /** Put the cursor back in the page, just before or after the block. */
  leave: (where: "before" | "after") => void;
  /** Whether it was left open, for when it is drawn again after scrolling out of sight. */
  wasOpen: () => boolean;
  keepOpen: (open: boolean) => void;
  /** Just made: it opens with the cursor in its title. */
  fresh: boolean;
}

/** Take the cursor out of the page. WebKit types wherever the selection is, even once the focus
 *  has left, so the selection has to go as well. */
export const dropCursor = () => {
  (document.activeElement as HTMLElement | null)?.blur();
  getSelection()?.removeAllRanges();
};

interface BlockProps {
  title: string;
  sealed: string;
  /** Left out where the page is only being read. */
  place?: Place;
}

function PrivateBlock(p: BlockProps) {
  const [open, setOpen] = createSignal(false);
  const [read, setRead] = createSignal(""); // what the read-only view shows
  let cipher = p.sealed; // the ciphertext the page holds
  let latest = "";       // the text as typed
  let stored = "";       // the text `cipher` holds
  let inner: EditorView | undefined;
  let titleBox: HTMLInputElement | undefined;
  let sealing: Promise<boolean> | null = null;
  let session = 0;       // counts the closings: a seal that outlives one writes its text and stops
  const pending = () => latest !== stored;

  /** Encrypt what's typed into the page, until the page has caught up. */
  const sealAll = async () => {
    const of = session;
    while (of === session && pending()) {
      const text = latest, was = cipher;
      let next: string;
      try { next = await api.privateSeal(text); } catch (e) { fail(e); return false; }
      if (cipher !== was) continue; // the page changed under it (an undo, say): that wins
      cipher = next; // first: the page is redrawn while it is written
      if (!p.place!.write({ sealed: next })) { cipher = was; return false; }
      if (of === session) stored = text;
    }
    return true;
  };
  const seal = (): Promise<boolean> => {
    if (!sealing && !pending()) return Promise.resolve(true);
    sealing ??= sealAll().finally(() => { sealing = null; });
    return sealing;
  };

  const load = async (): Promise<void> => {
    const of = cipher;
    const text = await api.privateOpen(of);
    if (of !== cipher) return load();
    latest = stored = text;
    setRead(text);
    if (inner && inner.state.doc.toString() !== text)
      inner.dispatch({ changes: { from: 0, to: inner.state.doc.length, insert: text }, annotations: Transaction.addToHistory.of(false) });
  };
  const clear = () => { session++; setOpen(false); latest = stored = ""; setRead(""); p.place?.resized(); };
  const openUp = async () => {
    if (open()) return true;
    if (!(await ensureUnlocked())) return false;
    try { await load(); } catch (e) { fail(e); return false; }
    setOpen(true);
    p.place?.keepOpen(true);
    p.place?.resized();
    return true;
  };
  const shut = async () => {
    if (!(await seal())) return false; // waits for one on its way; stays open while it can't be saved
    p.place?.keepOpen(false);
    clear();
    return true;
  };
  const into = async () => { if (await openUp()) setTimeout(() => inner?.focus()); };
  // opening puts the cursor inside, so what's typed next can't land on the page
  const flip = () => void (open() ? shut() : into());
  // Anywhere on the card but its two fields: the click must not hand the cursor to the page, which
  // is what WebKit does with a click on a button or on empty space.
  const holdCursor = (e: MouseEvent) => {
    if (!p.place || (e.target as HTMLElement).closest("input.pt-title, .pt-ed")) return;
    e.preventDefault();
    if (open()) inner?.focus();
    else dropCursor(); // nothing typed while it opens may land on the page
  };

  // locked: nothing readable stays on screen
  createEffect(on(() => lockInfo().unlocked, (unlocked) => {
    if (unlocked || !untrack(open)) return;
    p.place?.keepOpen(false);
    if (pending()) toast("Locked before your last typing could be saved, so it was discarded.", "error");
    clear();
  }));
  // the page's ciphertext changed by other means (undo, redo, a reload): show what it holds now
  createEffect(on(() => p.sealed, (sealed) => {
    if (sealed === cipher) return;
    cipher = sealed;
    stored = latest; // typing that wasn't written yet gives way
    if (open()) load().catch((e) => { fail(e); clear(); });
  }, { defer: true }));

  if (p.place) {
    const place = p.place;
    // leaving, quitting and locking wait until what's typed is in the page
    guardLeaving({
      blocks: () => pending() || !!sealing,
      leave: async () => (await seal()) || !!(await ask({ title: "Couldn't encrypt your private text", message: "Leaving now loses what you last typed in it.", ok: "Leave anyway", danger: true, focusCancel: true })),
    }, true);
    const beforeLock = (e: Event) => (e as CustomEvent<Promise<unknown>[]>).detail.push(seal());
    window.addEventListener("cp-seal-private", beforeLock);
    onCleanup(() => { window.removeEventListener("cp-seal-private", beforeLock); void seal(); });
    onMount(() => {
      // The cursor leaves the page at once (as soon as the block is on screen), so that nothing
      // meant for inside can be typed onto the page while it opens.
      if (place.fresh) queueMicrotask(() => titleBox?.focus());
      if (place.fresh || (place.wasOpen() && lockInfo().unlocked)) void openUp();
    });
  }

  const mountEditor = (el: HTMLDivElement) => {
    const place = p.place!;
    inner = new EditorView({
      parent: el,
      state: EditorState.create({
        doc: latest,
        selection: { anchor: latest.length },
        extensions: [
          keymap.of([
            { key: "Escape", run: () => { place.leave("after"); return true; } },
            // later, as closing takes this editor away
            { key: "Mod-Enter", run: () => { setTimeout(() => void shut().then((closed) => { if (closed) place.leave("after"); })); return true; } },
          ]),
          // With nowhere left to go, these are left to WebKit, which takes the cursor out into the page.
          Prec.lowest(keymap.of(["Alt-ArrowUp", "Alt-ArrowDown", "PageUp", "PageDown", "Alt-PageUp", "Alt-PageDown", "Ctrl-b", "Ctrl-f", "Ctrl-p", "Ctrl-n", "Ctrl-v"]
            .map((key) => ({ key, run: () => true, shift: () => true })))),
          // Private text can't be dragged: a slip would drop it on the page, unencrypted.
          EditorView.domEventHandlers({ dragstart: (e) => { e.preventDefault(); return true; } }),
          place.editor((text) => { latest = text; void seal(); }),
          EditorView.updateListener.of((u) => { if (u.geometryChanged) place.resized(); }),
        ],
      }),
    });
    // Taking a focused editor away (locked, closed) must not leave the cursor in the page. Asked of
    // the document, as the editor reports no focus while the app is in the background.
    onCleanup(() => { if (inner?.dom.contains(document.activeElement)) dropCursor(); inner?.destroy(); inner = undefined; });
  };

  const titleKeys = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === "Enter" && e.metaKey) { e.preventDefault(); flip(); }
    else if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); void into(); }
    else if (e.key === "Escape") { e.preventDefault(); p.place!.leave("after"); }
  };
  const remove = async () => {
    if (!(await ask({ title: "Delete this private toggle?", message: "What's inside goes with it. Undo brings it back.", ok: "Delete", danger: true }))) { inner?.focus(); return; }
    await seal(); // so that undo brings back all of it
    p.place!.remove();
  };
  // links in the read-only view: web links open in the browser, page links are left as text
  const click = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    e.stopPropagation(); // the reader would open it a second time
    const href = a.getAttribute("href");
    if (href) void api.open(href);
  };

  return (
    <div class="pt" classList={{ open: open() }} on:mousedown={holdCursor}>
      <div class="pt-h">
        <button class="pt-tg" aria-expanded={open()} title={open() ? "Close" : "Open (asks for your password if locked)"} onClick={flip}>
          <span class="tg-chev">{open() ? "▾" : "▸"}</span>
          <Lock size={13} />
        </button>
        <Show when={p.place} fallback={<button class="pt-title" onClick={flip}>{p.title || "Private"}</button>}>
          <input ref={titleBox} class="pt-title" value={p.title} placeholder="Private" spellcheck={false} title="The title is not encrypted"
            onInput={(e) => p.place!.write({ title: e.currentTarget.value })} onKeyDown={titleKeys} />
        </Show>
        <Show when={open() && p.place}>
          <button class="pt-del" title="Delete this private toggle" onClick={remove}><Trash2 size={14} /></button>
        </Show>
      </div>
      <Show when={open()}>
        <div class="pt-body">
          <Show when={p.place} fallback={<div class="rd-body" onClick={click} innerHTML={renderMarkdown(read(), { embeds: false, images: false }) || `<p class="faint">Empty.</p>`} />}>
            <div class="pt-ed" ref={mountEditor} />
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** Put a private toggle into an element that Solid doesn't own (the editor, the reader). */
export const mountPrivate = (el: HTMLElement, props: BlockProps) => render(() => <PrivateBlock {...props} />, el);
