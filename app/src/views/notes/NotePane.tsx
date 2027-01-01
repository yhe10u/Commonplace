// The middle column: the open note's header, title, tags, text and footer, or the welcome page.
import { createEffect, For, on, Show } from "solid-js";
import { api, type NoteKind } from "../../lib/api";
import { fail, followLink, toast } from "../../lib/store";
import Editor from "../../components/Editor";
import Reader, { ReadToggle } from "../../components/Reader";
import { readerOn, setReaderOn } from "../../lib/store";
import { kindColor } from "../../components/Graph";
import { openMenu } from "../../components/ui";
import { RecordCover } from "../../components/RecordCover";
import { OpenModeSwitch, OverlayBackdrop, OverlayClose, overlayClass, OverlayTools } from "../../lib/openMode";
import { LoginForm } from "../../components/LoginForm";
import { composeLogin } from "../../lib/logins";
import { ChangeSoloDialog, lockInfo, LockedNote, lockNow } from "../../components/LockUI";
import { G } from "../../components/Icon";
import { ChevronDown, Folder } from "lucide-solid";
import { KIND_LABEL, KIND_HELP, COVER_FIELD, newNote, folderOf } from "./model";
import type { NotesState } from "./useNotes";
import { NotesHome } from "./NotesHome";

export function NotePane(p: { s: NotesState }) {
  const { note, titleDraft, setTitleDraft, editorKey, status, tagDraft, setTagDraft, refs, change, load, changingPw, setChangingPw, overlay, closeNote, hasStep, step, lockThis, lockSolo, removeLock, commitTitle, login, words, setKind, addTag, addCover, remove, continueThought, moveMenu } = p.s;
  // a different note starts at the top
  let scroller: HTMLDivElement | undefined;
  createEffect(on(() => note()?.path, () => { if (scroller) scroller.scrollTop = 0; }));
  return (
    <>
    <Show when={overlay()}>
      <div class="editor-col ov-hold"><NotesHome onNew={() => newNote()} /></div>
    </Show>
    <OverlayBackdrop show={overlay()} onClick={closeNote} />
    <div class={`editor-col ${note() ? "pin" : ""} ${overlayClass(overlay())}`} role={overlay() ? "dialog" : undefined} aria-modal={overlay() ? "true" : undefined} aria-label={overlay() ? "Note" : undefined}>
      <Show when={note()} fallback={<NotesHome onNew={() => newNote()} />}>
        {(n) => (
          <div class="editor-inner">
            <div class="jdate">
              <button class="nf-chip kind-chip" style={{ "--kc": kindColor(n().kind) }} title={KIND_HELP[n().kind]} disabled={n().kind === "login"}
                onClick={(ev) => openMenu(ev, (Object.keys(KIND_LABEL) as NoteKind[]).filter((k) => k !== "login").map((k) => ({ label: KIND_LABEL[k], icon: n().kind === k ? "✓" : " ", action: () => setKind(k) })))}>
                <i class="kdot" style={{ background: kindColor(n().kind) }} /> {KIND_LABEL[n().kind]} <Show when={n().kind !== "login"}><ChevronDown size={12} /></Show>
              </button>
              <Show when={n().seq}><span class="seq" title="Sequence number">{n().seq}</span></Show>
              <button class="nf-chip" title="Move to another folder" onClick={(e) => moveMenu(e.clientX, e.clientY, n().path)}>
                <Folder size={13} /> {folderOf(n().path).replace(/\//g, " / ") || "Top level"}
              </button>
              <ReadToggle class="spacer" />
              <OverlayTools show={overlay()} prev={() => step(-1)} next={() => step(1)} canPrev={hasStep(-1)} canNext={hasStep(1)} prevTitle="Previous note" nextTitle="Next note" />
              <OpenModeSwitch />
              <OverlayClose show={overlay()} onClick={closeNote} />
              <button class="icon-btn" title="More" onClick={(ev) => openMenu(ev, [
                { label: "Continue this thought…", icon: "↳", action: continueThought },
                { label: "Move to folder…", icon: "→", action: () => moveMenu(ev.clientX, ev.clientY, n().path) },
                n().lock
                  ? (n().kind === "login" ? { label: "Logins stay locked", icon: "🔒", action: () => toast("Logins are always locked, so they can't hold a password in plain text.") } : { label: "Remove lock…", icon: "🔓", action: removeLock })
                  : { label: "Lock with the global password…", icon: "🔒", action: lockThis },
                ...(n().lock === "solo" ? [{ label: "Change this note's password…", icon: "🔑", action: () => setChangingPw(true) }] : []),
                ...(n().lock === "solo" && n().readable && lockInfo().bioAvailable
                  ? [n().bio
                    ? { label: "Turn off Touch ID for this note", icon: "☝", action: async () => { await api.noteBioDisable(n().path).catch(fail); load(n().path); } }
                    : { label: "Turn on Touch ID for this note", icon: "☝", action: async () => { try { await api.noteBioEnable(n().path); toast("Touch ID is on for this note. It asks for the password again after 48 hours or a restart."); } catch (e) { fail(e); } load(n().path); } }]
                  : []),
                ...(!n().lock ? [{ label: "Lock with its own password…", icon: "🔑", action: lockSolo }] : []),
                ...(lockInfo().unlocked || lockInfo().soloOpen > 0 ? [{ label: "Lock all notes now", icon: "🔒", action: lockNow }] : []),
                { label: n().cover ? "Change cover…" : "Add cover…", icon: "🖼", action: addCover },
                ...(n().cover ? [{ label: "Remove cover", icon: "✕", action: () => change({ cover: "" }, true) }] : []),
                { label: "Copy link", icon: "⧉", action: () => navigator.clipboard.writeText(`[[${n().title}]]`) },
                { label: "Show file in Finder", icon: "📁", action: () => api.reveal(n().path) },
                { sep: true, label: "" },
                { label: "Delete note", icon: "🗑", danger: true, action: remove },
              ])}><G c="⋯" /></button>
            </div>
            <div class="ov-scroll" ref={scroller}>
            <Show when={n().cover}>
              <RecordCover field={COVER_FIELD} value={n().cover} onChange={(v) => change({ cover: v ?? "" }, true)} />
            </Show>
            <input
              class="title-input"
              readOnly={!!n().lock && !n().readable}
              value={titleDraft()}
              onInput={(e) => setTitleDraft(e.currentTarget.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } if (e.key === "Escape") { setTitleDraft(n().title); e.currentTarget.blur(); } }}
              placeholder="Title (one idea)"
            />
            <Show when={n().lock && !n().readable}><LockedNote note={n()} onUnlocked={() => load(n().path)} /></Show>
            <Show when={changingPw()}><ChangeSoloDialog path={n().path} onClose={() => setChangingPw(false)} /></Show>
            <Show when={!(n().lock && !n().readable)}>
            <Show when={n().kind === "fleeting"}>
              <div class="process">
                <span><G c="📥" /> In your inbox.</span>
                <span class="faint">Process it:</span>
                <button class="btn sm" onClick={() => setKind("permanent")}><G c="→" /> Permanent</button>
                <button class="btn sm" onClick={() => setKind("literature")}><G c="→" /> Literature</button>
                <button class="btn sm ghost danger" onClick={remove}>Delete</button>
              </div>
            </Show>
            <div class="props">
              <span class="pk"># Tags</span>
              <span class="pv">
                <For each={n().tags}>{(t) => <span class="chip">{t}<button onClick={() => change({ tags: n().tags.filter((x) => x !== t) }, true)}><G c="✕" /></button></span>}</For>
                <input class="tag-input" placeholder="+ add tag" value={tagDraft()}
                  onInput={(e) => { const v = e.currentTarget.value; v.endsWith(",") ? (setTagDraft(v), addTag()) : setTagDraft(v); }}
                  onKeyDown={(e) => { if (e.key === "Enter") addTag(); if (e.key === "Backspace" && !tagDraft() && n().tags.length) change({ tags: n().tags.slice(0, -1) }, true); }}
                  onBlur={addTag}
                />
              </span>
              <Show when={n().kind === "literature" || n().source}>
                <span class="pk"><G c="📚" /> Source</span>
                <span class="pv"><input class="tag-input" style={{ width: "100%" }} placeholder="Book, article, video, URL…" value={n().source} onInput={(e) => change({ source: e.currentTarget.value })} /></span>
              </Show>
            </div>
            <Show when={readerOn()}>
              <Reader value={login()?.rest ?? n().body} onFollow={followLink} onEdit={() => setReaderOn(false)} ref={(a) => (refs.reader = a)} />
            </Show>
            <Show when={login()}><LoginForm value={login()!.fields} onChange={(fields) => change({ body: composeLogin(fields, login()!.rest) })} /></Show>
            <div style={{ display: readerOn() ? "none" : "block" }}>
            <Editor
              toolbar
              value={login()?.rest ?? n().body}
              docKey={editorKey()}
              onChange={(body) => change({ body: login() ? composeLogin(login()!.fields, body) : body })}
              onFollow={followLink}
              pageTitle={n().title}
              ref={(a) => (refs.editor = a)}
              placeholder="Write one idea in your own words. Type / for commands, [[ to link another note, a day, or a habit. Right-click a paragraph to copy a link to it; ![[Note]] on its own line shows a note inline."
            />
            </div>
            </Show>
            </div>
            <Show when={!(n().lock && !n().readable)}>
            <div class="jfoot">
              <span>{words()} words</span>
              <span>{status()}</span>
              <span class="faint" title="Permanent id">id {n().id}</span>
              <a class="spacer" onClick={() => api.reveal(n().path)} title="Show in Finder">{n().path}</a>
            </div>
            </Show>
          </div>
        )}
      </Show>
    </div>
    </>
  );
}
