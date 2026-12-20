// The left column: note types, search and filters, and the folder tree (or the search results).
import { For, Show } from "solid-js";
import { dateWithYear } from "../../lib/dates";
import { openNote, route, setRoute } from "../../lib/store";
import { kindColor } from "../../components/Graph";
import { Lock } from "lucide-solid";
import { G } from "../../components/Icon";
import { FolderPlus } from "lucide-solid";
import { ideas } from "../../lib/ideas";
import { FILTERS } from "./model";
import type { NotesState } from "./useNotes";

export function Sidebar(p: { s: NotesState }) {
  const { filter, note, list, counts, hl, shown, showSide, Handle, query, setQuery, mode, setMode, period, tagsOn, allTags, setAllTags, tagList, span, stepPeriod, pickPeriod, toggleTag, filtering, clearFilters, visibleTags, found, dropOn, tree, newFolder, NoteRow, FolderNode } = p.s;
  return (
    <Show when={showSide("left")}>
    <div class="jcol jlist">
      <Show when={shown("types")}>
      <div class="nfilters">
        <For each={FILTERS}>
          {(f) => (
            <button class={filter() === f.key ? "on" : ""} onClick={() => setRoute({ ...route(), filter: f.key })}>
              <Show when={f.kind}><i style={{ background: kindColor(f.kind!) }} /></Show>
              {f.label}
              <span>{f.kind ? counts()?.byKind[f.kind] ?? 0 : counts()?.total ?? 0}</span>
            </button>
          )}
        </For>
      </div>
      </Show>
      <Show when={shown("find")}>
      <div class="jfind">
        <div class="jfind-q">
          <input class="input" placeholder={mode() === "meaning" ? "⌕ Describe an idea…" : "⌕ Search notes…"} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
          <Show when={ideas()?.state === "ready" || ideas()?.state === "indexing"}>
            <div class="seg jfind-mode">
              <button class={mode() === "words" ? "on" : ""} title="Find these words" onClick={() => setMode("words")}>Words</button>
              <button class={mode() === "meaning" ? "on" : ""} title="Find notes about this, in any words" onClick={() => setMode("meaning")}>Meaning</button>
            </div>
          </Show>
        </div>
        <div class="jfind-period" title="When the note was written">
          <For each={[["any", "Any time"], ["year", "Year"], ["month", "Month"], ["week", "Week"]] as const}>
            {([id, label]) => <button class={period() === id ? "on" : ""} onClick={() => pickPeriod(id)}>{label}</button>}
          </For>
        </div>
        <Show when={period() !== "any"}>
          <div class="jfind-step">
            <button class="icon-btn" title="Earlier" onClick={() => stepPeriod(-1)}><G c="‹" /></button>
            <span>{span().label}</span>
            <button class="icon-btn" title="Later" onClick={() => stepPeriod(1)}><G c="›" /></button>
          </div>
        </Show>
        <Show when={tagList()?.length}>
          <div class="jfind-tags">
            <For each={visibleTags()}>
              {([t, n]) => <button class={`chip ${tagsOn().includes(t) ? "on" : ""}`} onClick={() => toggleTag(t)}>#{t}<Show when={n}><span class="faint"> {n}</span></Show></button>}
            </For>
            <Show when={tagList()!.length > 8}><button class="chip ghost" onClick={() => setAllTags(!allTags())}>{allTags() ? "fewer" : `+${tagList()!.length - 8} more`}</button></Show>
          </div>
        </Show>
      </div>
      </Show>
      <Show when={filtering()} fallback={
        <Show when={shown("folders")}>
          <div class={`nf-head ${dropOn() === "folder:" ? "drop" : ""}`} data-drop="folder:">
            <span>Folders</span>
            <button class="icon-btn" title="New folder" onClick={() => newFolder()}><FolderPlus size={15} /></button>
          </div>
          <For each={tree().folders}>{(t) => <FolderNode t={t} />}</For>
          <For each={tree().notes}>{(n) => <NoteRow n={n} />}</For>
          <Show when={!list()?.length}><div class="empty">{filter() === "inbox" ? "Inbox zero. Capture ideas with ⌘⇧N." : "No notes here yet."}</div></Show>
        </Show>
      }>
        <div class="jfind-count">
          <span>{found.loading ? "Searching…" : `${found()?.length ?? 0} ${found()?.length === 1 ? "note" : "notes"}`}</span>
          <button class="btn ghost sm" onClick={clearFilters}>Clear</button>
        </div>
        <For each={found()} fallback={<Show when={!found.loading}><div class="empty">No matches</div></Show>}>
          {(h) => (
            <div role="button" tabindex="0" class={`li ${h.path === note()?.path ? "on" : ""}`} onClick={() => openNote(h.path, filter())}>
              <div class="d"><i class="kdot" style={{ background: kindColor(h.kind) }} />{dateWithYear(h.created)}
                <Show when={h.seq}><span class="seq">{h.seq}</span></Show>
              </div>
              <div class="t">{h.locked && <span class="lk-badge"><Lock size={12} /></span>}{h.title}</div>
              <div class="x">{h.locked ? <span class="faint">Locked</span> : h.excerpt ? hl(h.excerpt) : <span class="faint">Empty</span>}</div>
            </div>
          )}
        </For>
      </Show>
    </div>
    <Handle side="left" />
    </Show>
  );
}
