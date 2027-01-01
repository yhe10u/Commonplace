// A private toggle list: its title shows, what's inside is ciphertext until the vault is unlocked.
// The opened text lives only here and in the editing dialog. It is never put into the page's text,
// so it can't reach the file, the search index or the undo history.
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";
import { Lock } from "lucide-solid";
import { api } from "../lib/api";
import { renderMarkdown } from "../lib/reader";
import { fail, guardLeaving, toast } from "../lib/store";
import { tabIndent } from "../lib/tabIndent";
import { ensureUnlocked, lockInfo } from "./LockUI";
import { Modal } from "./ui";
import { ask } from "./Dialog";

/** `apply` puts the new title and ciphertext into the page; false if that place is gone. */
interface Draft { title: string; text: string; apply: (title: string, sealed: string) => boolean }
const [draft, setDraft] = createSignal<Draft | null>(null);
export const editPrivate = (d: Draft) => { setDraft(d); };

interface BlockProps {
  title: string;
  sealed: string;
  /** Left out where the page is only being read. */
  onSave?: (title: string, sealed: string) => boolean;
  onDelete?: () => void;
}

// the block just saved comes back open, as it was being worked on
let justSaved = "";

function PrivateBlock(p: BlockProps) {
  const [text, setText] = createSignal<string | null>(null);
  createEffect(() => { if (!lockInfo().unlocked) setText(null); });
  const open = () => text() !== null;
  if (p.sealed === justSaved) {
    justSaved = "";
    api.privateOpen(p.sealed).then(setText).catch(() => {}); // locked again meanwhile: stays closed
  }
  const toggle = async () => {
    if (open()) return setText(null);
    if (!(await ensureUnlocked())) return;
    try { setText(await api.privateOpen(p.sealed)); } catch (e) { fail(e); }
  };
  const remove = async () => {
    if (await ask({ title: "Delete this private toggle?", message: "What's inside goes with it. Undo brings it back.", ok: "Delete", danger: true })) p.onDelete!();
  };
  // links written inside: web links open in the browser, page links are left as text
  const click = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    e.stopPropagation(); // the reader would open it a second time
    const href = a.getAttribute("href");
    if (href) void api.open(href);
  };
  return (
    <div class="pt" classList={{ open: open() }}>
      <button class="pt-h" aria-expanded={open()} title={open() ? "Close" : "Open (asks for your password if locked)"} onClick={toggle}>
        <span class="tg-chev">{open() ? "▾" : "▸"}</span>
        <Lock size={13} />
        <span class="pt-title">{p.title || "Private"}</span>
      </button>
      <Show when={open()}>
        <div class="pt-body">
          <div class="rd-body" onClick={click} innerHTML={renderMarkdown(text() ?? "", { embeds: false, images: false }) || `<p class="faint">Empty.</p>`} />
          <Show when={p.onSave}>
            <div class="pt-acts">
              <button class="btn sm" onClick={() => editPrivate({ title: p.title, text: text() ?? "", apply: p.onSave! })}>Edit</button>
              <Show when={p.onDelete}><button class="btn sm ghost" onClick={remove}>Delete</button></Show>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** Put a private toggle into an element that Solid doesn't own (the editor, the reader). */
export const mountPrivate = (el: HTMLElement, props: BlockProps) => render(() => <PrivateBlock {...props} />, el);

function Dialog(p: { draft: Draft }) {
  const [title, setTitle] = createSignal(p.draft.title);
  const [text, setText] = createSignal(p.draft.text);
  const [busy, setBusy] = createSignal(false);
  const dirty = () => title() !== p.draft.title || text() !== p.draft.text;
  const close = () => setDraft(null);
  const save = async () => {
    setBusy(true);
    try {
      const sealed = await api.privateSeal(text());
      justSaved = sealed;
      if (!p.draft.apply(title().trim() || "Private", sealed)) {
        toast("The page changed, so this couldn't be put back into it. Copy your text before closing.", "error");
        return false;
      }
      close();
      return true;
    } catch (e) { fail(e); return false; } finally { setBusy(false); }
  };
  const cancel = async () => {
    if (!dirty() || (await ask({ title: "Discard what you typed?", message: "It hasn't been saved.", ok: "Discard", danger: true, focusCancel: true }))) close();
  };
  // going to another page saves first
  guardLeaving({ blocks: () => dirty(), leave: save });
  // about to lock: seal what's typed while the key is still there, and take it off the screen
  const beforeLock = (e: Event) =>
    (e as CustomEvent<Promise<unknown>[]>).detail.push((async () => { if (dirty() && !(await save())) toast("Locked before your private text could be saved, so it was discarded.", "error"); close(); })());
  window.addEventListener("cp-seal-private", beforeLock);
  onCleanup(() => window.removeEventListener("cp-seal-private", beforeLock));

  return (
    <Modal title="Private toggle" onClose={cancel} width={560}>
      <div class="tpl-ed">
        <label class="tpl-ed-name">
          <span>Title (anyone can read this)</span>
          <input class="input" placeholder="e.g. Bank details" value={title()} onInput={(e) => setTitle(e.currentTarget.value)} />
        </label>
        <label class="tpl-ed-body">
          <span>Inside (encrypted)</span>
          <textarea class="input" spellcheck={false} autocomplete="off" value={text()} onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => { tabIndent(e); if (e.metaKey && e.key === "s") { e.preventDefault(); void save(); } }} />
        </label>
        <div class="faint tpl-ed-hint">Opens with your lock password or Touch ID. If you forget the password, only your recovery key gets it back.</div>
      </div>
      <div class="foot">
        <button class="btn spacer" onClick={cancel}>Cancel</button>
        <button class="btn pri" disabled={busy()} onClick={save}>Save</button>
      </div>
    </Modal>
  );
}

export function PrivateEditorHost() {
  // closing the vault takes the dialog, and what was in it, with it
  onCleanup(() => setDraft(null));
  return <Show when={draft()} keyed>{(d) => <Dialog draft={d} />}</Show>;
}
