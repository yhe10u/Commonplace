// The right column: thoughts like this one, local graph, mentions, related notes, sequence, templates.
import { For, Show } from "solid-js";
import { api } from "../../lib/api";
import { dateWithYear, distance } from "../../lib/dates";
import { openJournal, openNote } from "../../lib/store";
import LocalGraph, { GRAPH_LEGEND, kindColor } from "../../components/Graph";
import { G, Ico } from "../../components/Icon";
import { closeness, ideas, turnOnIdeas } from "../../lib/ideas";
import type { NotesState } from "./useNotes";

export function Connections(p: { s: NotesState }) {
  const { note, refs, templates, setEditing, applyTemplate, templateMenu, continueThought, linkMention, openAny, hl, shown, showSide, Handle, echoes, backlinks, unlinked, graph, sequence, related } = p.s;
  return (
    <Show when={showSide("right")}>
    <Handle side="right" />
    <div class="jcol jside">
      <Show when={note()} fallback={<div class="card" style={{ padding: "14px" }}><div class="card-h">Connections</div><div class="faint" style={{ "font-size": "12px" }}>Open a note to see what links to it, what mentions it, and its neighbourhood.</div></div>}>
        <Show when={shown("echoes")}>
        <div class="card">
          <div class="card-h"><G c="✦" /> Thought this before
            <Show when={ideas()?.state === "ready" && echoes()?.length}><span class="more">{echoes()!.length}</span></Show>
          </div>
          <Show when={ideas()?.state === "ready"} fallback={
            <Show when={ideas()?.enabled && ideas()?.state !== "error"} fallback={
              <>
                <div class="faint rel-intro">Finds other notes and journal days with the same idea, even in different words.</div>
                <Show when={ideas()?.state === "error"}><div class="rel-err">{ideas()!.error}</div></Show>
                <button class="btn sm" onClick={turnOnIdeas}>{ideas()?.state === "error" ? "Try again" : "Turn on"}</button>
                <div class="faint rel-intro" style={{ "margin-top": "6px" }}>Downloads a 23 MB language model once. It runs on this Mac; your notes never leave it.</div>
              </>
            }>
              <div class="faint rel-intro">
                {ideas()?.state === "loading" ? "Getting the language model ready…" : `Reading your notes and entries… ${ideas()?.done ?? 0} of ${ideas()?.total ?? 0}`}
              </div>
              <Show when={ideas()?.state === "indexing" && ideas()!.total}>
                <div class="rel-bar"><i style={{ width: `${(100 * ideas()!.done) / ideas()!.total}%` }} /></div>
              </Show>
            </Show>
          }>
            <For each={echoes()} fallback={<div class="faint rel-intro">{echoes.loading ? "Looking…" : "Nothing close yet. Write a little more, or this may be a new thought."}</div>}>
              {(r) => (
                <div role="button" tabindex="0" class="li rel" title={`Lines up with what you wrote here: “${r.now}”`}
                  onClick={() => (r.module === "journal" ? openJournal(r.date) : openNote(r.path))}>
                  <div class="d">{r.module === "journal" ? "Journal" : "Note"} — {dateWithYear(r.date)}
                    <Show when={note()!.created && r.date}> — {distance(r.date, note()!.created)}</Show>
                    <span class="rel-score">{closeness(r.score)}</span>
                  </div>
                  <Show when={r.title}><div class="t">{r.title}</div></Show>
                  <div class="x rel-then">“{r.then}”</div>
                </div>
              )}
            </For>
          </Show>
        </div>
        </Show>

        <Show when={shown("graph")}>
        <div class="card">
          <div class="card-h"><G c="◎" /> Local graph<span class="more">2 links deep</span></div>
          <Show when={graph()?.nodes.length && graph()!.nodes.length > 1} fallback={<div class="faint" style={{ "font-size": "12px" }}>No links yet</div>}>
            <LocalGraph graph={graph()!} center={note()!.path} onOpen={(p, m) => openAny(p, m)} />
            <div class="graph-legend"><For each={GRAPH_LEGEND}>{([k, l]) => <span><i style={{ background: kindColor(k) }} />{l}</span>}</For></div>
          </Show>
        </div>
        </Show>

        <Show when={shown("mentions")}>
        <div class="card">
          <div class="card-h"><G c="↙" /> Linked mentions<span class="more">{backlinks()?.length ?? 0}</span></div>
          <For each={backlinks()} fallback={<div class="faint" style={{ "font-size": "12px" }}>Nothing links here yet.</div>}>
            {(b) => (
              <div role="button" tabindex="0" class="li" onClick={() => openAny(b.path, b.module, b.title)}>
                <div class="d"><i class="kdot" style={{ background: kindColor(b.module === "note" ? "permanent" : b.module) }} />{b.module === "journal" ? `Journal — ${b.date}` : b.module}</div>
                <div class="t">{b.title || b.date}</div>
                <div class="x">{b.snippet}</div>
              </div>
            )}
          </For>
        </div>
        </Show>

        <Show when={shown("unlinked") && unlinked()?.length}>
          <div class="card">
            <div class="card-h"><G c="⋯" /> Unlinked mentions<span class="more">{unlinked()!.length}</span></div>
            <For each={unlinked()}>
              {(m) => (
                <div class="li" style={{ cursor: "default" }}>
                  <div class="d">{m.module === "journal" ? "Journal" : m.module}<button class="btn sm spacer" onClick={() => linkMention(m.path)}>Link</button></div>
                  <div class="t" role="button" tabindex="0" style={{ cursor: "pointer" }} onClick={() => openAny(m.path, m.module, m.title)}>{m.title || m.path.split("/").pop()?.replace(".md", "")}</div>
                  <div class="x">{hl(m.snippet)}</div>
                </div>
              )}
            </For>
          </div>
        </Show>

        <Show when={shown("related") && related()?.length}>
          <div class="card">
            <div class="card-h"><G c="⌁" /> Related<span class="more">shared words, not linked yet</span></div>
            <For each={related()}>
              {(r) => (
                <div class="li" style={{ cursor: "default" }}>
                  <div class="d"><i class="kdot" style={{ background: kindColor(r.kind) }} />{r.kind === "journal" ? "Journal" : r.kind === "record" ? "Collection" : r.kind}
                    <button class="btn sm spacer" title="Add a link to it at the end of this note" onClick={() => refs.editor?.insert(`\n- Related: [[${r.kind === "journal" ? r.path.split("/").pop()!.replace(".md", "") : r.title}]]`)}><G c="＋" /> link</button>
                  </div>
                  <div class="t" role="button" tabindex="0" style={{ cursor: "pointer" }} onClick={() => openAny(r.path, r.kind === "journal" ? "journal" : r.kind === "record" ? "record" : "note", r.title)}>{r.title}</div>
                  <div class="x">{r.excerpt}</div>
                </div>
              )}
            </For>
          </div>
        </Show>

        <Show when={shown("sequence")}>
        <div class="card">
          <div class="card-h"><G c="↳" /> Sequence</div>
          <Show when={sequence()?.parent}>
            {(p) => <div role="button" tabindex="0" class="li" onClick={() => openNote(p().path)}><div class="d">Continues <span class="seq">{p().seq}</span></div><div class="t">{p().title}</div></div>}
          </Show>
          <For each={sequence()?.children}>
            {(c) => <div role="button" tabindex="0" class="li" onClick={() => openNote(c.path)}><div class="d">Continued by <span class="seq">{c.seq}</span></div><div class="t">{c.title}</div></div>}
          </For>
          <button class="btn sm" onClick={continueThought}><G c="↳" /> Continue this thought</button>
        </div>
        </Show>

        <Show when={shown("templates")}>
        <div class="card">
          <div class="card-h">
            <G c="☰" /> Templates
            <span class="more">
              <button class="icon-btn" title="Show the Templates folder in Finder" onClick={() => api.reveal("Templates")}><G c="📁" /></button>
              <button class="icon-btn" title="New template" onClick={() => setEditing({ name: null, isDefault: false })}><G c="＋" /></button>
            </span>
          </div>
          <For each={templates()}>
            {(t) => (
              <div class="tpl-row" onContextMenu={(ev) => templateMenu(ev, t)}>
                <button class="tpl" onClick={() => applyTemplate(t.name)} title={t.path ? `Add "${t.name}" to this note` : "Empty the note"}>
                  <span class="tpl-ic">{t.path ? (t.icon ? <Ico v={t.icon} /> : "—") : "▢"}</span>
                  <span class="tpl-nm">{t.name}</span>
                  <Show when={t.isDefault}><span class="tpl-def">new notes</span></Show>
                </button>
                <Show when={t.path}>
                  <button class="icon-btn tpl-edit" title="Edit template" aria-label={`Edit template ${t.name}`} onClick={() => setEditing({ name: t.name, isDefault: t.isDefault })}><G c="✎" /></button>
                </Show>
                <button class="icon-btn tpl-more" title="More" onClick={(ev) => templateMenu(ev, t)}><G c="⋯" /></button>
              </div>
            )}
          </For>
        </div>
        </Show>
      </Show>
    </div>
    </Show>
  );
}
