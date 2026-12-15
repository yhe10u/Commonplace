// Journal: one Markdown file per day. Fields (mood, energy, tags) live in the
// file's frontmatter; the body is free Markdown with [[links]].
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api, type Entry } from "../lib/api";
import { addDays, isoWeek, longDate, MOODS, parse, relative, shortDate, today } from "../lib/dates";
import { bump, dataVersion, externalChange, fail, followLink, go, openHabit, openJournal, route, toast } from "../lib/store";
import Editor from "../components/Editor";
import { Heatmap, MiniCalendar, MoodPicker, openMenu, range } from "../components/ui";
import { ask } from "../components/Dialog";
import { G } from "../components/Icon";

const PROMPTS = [
  "What would make tomorrow feel like a good day?",
  "What surprised you today?",
  "What are you avoiding, and why?",
  "Who made today better?",
  "What did you learn about yourself this week?",
  "What drained your energy today? What gave it back?",
  "Describe a small moment you want to remember.",
  "What's one thing you'd tell yourself a year ago?",
  "What are you looking forward to?",
  "What's taking up the most space in your head right now?",
  "What went better than expected?",
  "If today had a title, what would it be?",
  "What would you do differently if you lived today again?",
  "What's a decision you're putting off?",
  "What made you laugh recently?",
];

export default function Journal() {
  const date = () => route().date ?? today();
  const [entry, setEntry] = createSignal<Entry | null>(null);
  const [editorKey, setEditorKey] = createSignal("");
  const [status, setStatus] = createSignal<"saved" | "saving" | "unsaved" | "">("");
  const [query, setQuery] = createSignal("");
  const [calMonth, setCalMonth] = createSignal(date());
  const [prompt, setPrompt] = createSignal(PROMPTS[Math.floor(Math.random() * PROMPTS.length)]);
  const [tagDraft, setTagDraft] = createSignal("");
  const [listLimit, setListLimit] = createSignal(40);
  let templateBody = "";
  let dirty = false;
  let timer: number | undefined;
  let editorApi: { insert: (t: string) => void; focus: () => void; reveal: (a: string) => boolean } | undefined;

  // ---------- load & save ----------
  const meaningful = (e: Entry) =>
    e.exists || !!e.title.trim() || e.mood != null || e.energy != null || e.tags.length > 0 || e.body.trim() !== templateBody.trim();

  const flush = async () => {
    clearTimeout(timer);
    const e = entry();
    if (!dirty || !e) return;
    if (!meaningful(e)) { dirty = false; return; }
    dirty = false;
    setStatus("saving");
    try {
      const saved = await api.journalSave(e);
      // keep the live editor text; only take what the backend added (exists/path)
      setEntry((cur) => (cur && cur.date === saved.date ? { ...cur, exists: true, path: saved.path } : cur));
      setStatus("saved");
      bump();
    } catch (err) {
      dirty = true;
      setStatus("unsaved");
      fail(err);
    }
  };
  const change = (patch: Partial<Entry>, immediate = false) => {
    const e = entry();
    if (!e) return;
    setEntry({ ...e, ...patch });
    dirty = true;
    setStatus("unsaved");
    clearTimeout(timer);
    timer = window.setTimeout(flush, immediate ? 0 : 700);
  };
  const load = async (d: string) => {
    await flush();
    try {
      const e = await api.journalGet(d);
      templateBody = e.exists ? "" : e.body;
      dirty = false;
      setEntry(e);
      setStatus(e.exists ? "saved" : "");
      setEditorKey(`${d}:${Date.now()}`);
      setCalMonth(d);
      const anchor = route().anchor;
      if (anchor) setTimeout(() => editorApi?.reveal(anchor), 60);
    } catch (err) { fail(err); }
  };
  createEffect(on(date, (d) => load(d)));
  onCleanup(() => { flush(); });
  window.addEventListener("beforeunload", flush);
  onCleanup(() => window.removeEventListener("beforeunload", flush));

  // the file changed outside the app (Obsidian, VS Code, sync…)
  createEffect(on(externalChange, (c) => {
    const e = entry();
    if (!e || !c.paths.includes(e.path)) return;
    if (dirty) return toast("This entry changed on disk. Your unsaved edits were kept.");
    load(e.date);
  }, { defer: true }));

  // ---------- side data ----------
  const [list] = createResource(() => [dataVersion(), listLimit()] as const, ([, n]) => api.journalList(n));
  const [hits] = createResource(() => (query().trim().length >= 2 ? query().trim() : null), (q) => api.search(q, "journal", 40));
  const [marks] = createResource(() => [calMonth().slice(0, 7), dataVersion()] as const, async ([m]) => {
    const from = addDays(`${m}-01`, -7);
    return new Set((await api.journalRange(from, addDays(`${m}-01`, 45))).filter((p) => p.words > 0 || p.mood).map((p) => p.date));
  });
  const [stats] = createResource(dataVersion, () => api.journalStats(today()));
  const [heat] = createResource(dataVersion, async () => {
    const from = addDays(today(), -181);
    const written = new Map((await api.journalRange(from, today())).map((p) => [p.date, p]));
    return range(from, today()).map((d) => {
      const p = written.get(d);
      return { date: d, ratio: p ? (p.words > 0 ? Math.min(1, 0.35 + p.words / 400) : 0.3) : null };
    });
  });
  const [otd] = createResource(() => [date(), dataVersion()] as const, ([d]) => api.onThisDay(d));
  const [templates] = createResource(dataVersion, () => api.templates());
  // keyed by a string so typing (which changes the entry) doesn't refetch
  const [backlinks] = createResource(() => (entry()?.exists ? `${entry()!.path}|${dataVersion()}` : null), (key) => api.backlinks(key.split("|")[0]));
  const [habitsDone] = createResource(() => [date(), dataVersion()] as const, ([d]) => api.habitsDoneOn(d));

  const words = createMemo(() => (entry()?.body.match(/[\p{L}\p{N}]+/gu) ?? []).length);

  // ---------- actions ----------
  const applyTemplate = async (name: string) => {
    const e = entry();
    if (!e) return;
    const body = await api.applyTemplate(name, e.date);
    const blank = !e.body.trim() || e.body.trim() === templateBody.trim();
    if (blank) {
      setEntry({ ...e, body });
      setEditorKey(`${e.date}:${Date.now()}`);
      change({ body });
    } else {
      editorApi?.insert(`\n${body}`);
    }
  };
  const addTag = () => {
    const t = tagDraft().trim().replace(/^#/, "").replace(/,/g, "");
    if (!t || !entry()) return setTagDraft("");
    if (!entry()!.tags.includes(t)) change({ tags: [...entry()!.tags, t] }, true);
    setTagDraft("");
  };
  const remove = async () => {
    const e = entry();
    if (!e?.exists || !(await ask({ title: "Delete this entry?", message: `The entry for ${longDate(e.date)} moves to your vault's .ltms/trash folder.`, ok: "Delete", danger: true }))) return;
    try {
      dirty = false;
      await api.journalDelete(e.date);
      bump();
      load(e.date);
      toast("Entry moved to .ltms/trash");
    } catch (err) { fail(err); }
  };
  const nav = (n: number) => openJournal(addDays(date(), n));

  const onKey = (e: KeyboardEvent) => {
    if (!e.metaKey) return;
    if (e.key === "[") { e.preventDefault(); nav(-1); }
    if (e.key === "]") { e.preventDefault(); nav(1); }
    if (e.key === "s") { e.preventDefault(); flush(); }
  };
  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));

  return (
    <section class="view" style={{ "padding-bottom": "0" }}>
      <div class="top">
        <div><h1>Journal</h1><div class="sub">{stats()?.entries ?? 0} entries · {(stats()?.words ?? 0).toLocaleString()} words · one Markdown file per day</div></div>
        <div class="acts">
          <button class="btn" onClick={() => nav(-1)} title="Previous day (⌘[)"><G c="‹" /></button>
          <button class="btn" onClick={() => openJournal(today())} disabled={date() === today()}>Today</button>
          <button class="btn" onClick={() => nav(1)} title="Next day (⌘])"><G c="›" /></button>
        </div>
      </div>
      <div class="jwrap">
        {/* ---------- left: calendar + entries ---------- */}
        <div class="jcol jlist">
          <MiniCalendar selected={date()} marks={marks()} onPick={(d) => openJournal(d)} onMonth={setCalMonth} />
          <input class="input" placeholder="⌕ Search entries…" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
          <Show when={query().trim().length >= 2} fallback={
            <>
              <For each={list()} fallback={<div class="empty">No entries yet. Start writing today.</div>}>
                {(e) => (
                  <div role="button" tabindex="0" class={`li ${e.date === date() ? "on" : ""}`} onClick={() => openJournal(e.date)}>
                    <div class="d">{relative(e.date)} <span>{e.mood ? MOODS[e.mood - 1] : ""}</span></div>
                    <div class="t">{e.title || "Untitled"}</div>
                    <div class="x">{e.excerpt}</div>
                  </div>
                )}
              </For>
              <Show when={(list()?.length ?? 0) >= listLimit()}>
                <button class="btn ghost" style={{ width: "100%", "justify-content": "center" }} onClick={() => setListLimit(listLimit() + 60)}>Load more</button>
              </Show>
            </>
          }>
            <For each={hits()} fallback={<div class="empty">No matches</div>}>
              {(h) => (
                <div role="button" tabindex="0" class="li" onClick={() => openJournal(h.date!)}>
                  <div class="d">{shortDate(h.date!)}</div>
                  <div class="t">{h.title || "Untitled"}</div>
                  <div class="x">{h.snippet.split(/(«[^»]*»)/).map((part) => (part.startsWith("«") ? <span class="hl">{part.slice(1, -1)}</span> : part))}</div>
                </div>
              )}
            </For>
          </Show>
        </div>

        {/* ---------- center: the entry ---------- */}
        <div class="editor-col">
          <Show when={entry()}>
            {(e) => (
              <div class="editor-inner">
                <div class="jdate">
                  {longDate(e().date)} · Week {isoWeek(e().date)}
                  <Show when={e().date !== today()}><span class="faint" style={{ "text-transform": "none", "letter-spacing": 0, "font-weight": 400 }}>({relative(e().date)})</span></Show>
                  <button class="icon-btn spacer" title="More" onClick={(ev) => openMenu(ev, [
                    { label: "Show file in Finder", icon: "📁", action: () => e().exists ? api.reveal(e().path) : toast("Not saved yet") },
                    { label: "Copy link to this day", icon: "⧉", action: () => navigator.clipboard.writeText(`[[${e().date}]]`) },
                    { sep: true, label: "" },
                    { label: "Delete entry", icon: "🗑", danger: true, action: remove },
                  ])}><G c="⋯" /></button>
                </div>
                <input class="title-input" placeholder="Give today a title…" value={e().title} onInput={(ev) => change({ title: ev.currentTarget.value })} />
                <div class="props">
                  <span class="pk">🙂 Mood</span>
                  <span class="pv"><MoodPicker small value={e().mood} onChange={(m) => change({ mood: m }, true)} /></span>
                  <span class="pk"><G c="⚡" /> Energy</span>
                  <span class="pv">
                    <span class="dots">
                      <For each={[1, 2, 3, 4, 5]}>{(n) => <button class={(e().energy ?? 0) >= n ? "f" : ""} title={`${n}/5`} onClick={() => change({ energy: e().energy === n ? null : n }, true)} />}</For>
                    </span>
                    <span class="faint" style={{ "font-size": "11.5px", "margin-left": "6px" }}>{e().energy ? `${e().energy}/5` : ""}</span>
                  </span>
                  <span class="pk"># Tags</span>
                  <span class="pv">
                    <For each={e().tags}>{(t) => <span class="chip">{t}<button onClick={() => change({ tags: e().tags.filter((x) => x !== t) }, true)}><G c="✕" /></button></span>}</For>
                    <input class="tag-input" placeholder="+ add tag" value={tagDraft()}
                      onInput={(ev) => { const v = ev.currentTarget.value; v.endsWith(",") ? (setTagDraft(v), addTag()) : setTagDraft(v); }}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter") addTag();
                        if (ev.key === "Backspace" && !tagDraft() && e().tags.length) change({ tags: e().tags.slice(0, -1) }, true);
                      }}
                      onBlur={addTag}
                    />
                  </span>
                  <span class="pk"><G c="◉" /> Habits</span>
                  <span class="pv">
                    <For each={habitsDone()} fallback={<span class="faint">None logged</span>}>
                      {(h) => <span class="chip link" onClick={() => openHabit(h.id)}>{h.icon} {h.name}</span>}
                    </For>
                    <button class="btn ghost sm" onClick={() => go("habits", { date: e().date })}>log habits →</button>
                  </span>
                </div>
                <Editor
                  value={e().body}
                  docKey={editorKey()}
                  onChange={(body) => change({ body })}
                  onFollow={followLink}
                  pageTitle={e().date}
                  placeholder="Write about your day. Type [[ to link a day or a habit."
                  ref={(a) => (editorApi = a)}
                />
                <div class="jfoot">
                  <span>{words()} words</span>
                  <span>{status() === "saving" ? "Saving…" : status() === "unsaved" ? "Editing…" : status() === "saved" ? "✓ Saved" : "Not saved yet: start typing"}</span>
                  <a class="spacer" onClick={() => e().exists && api.reveal(e().path)} title="Show in Finder">{e().path}</a>
                </div>
              </div>
            )}
          </Show>
        </div>

        {/* ---------- right: context ---------- */}
        <div class="jcol jside">
          <div class="card">
            <div class="card-h"><G c="🔥" /> Streak<span class="more">best {stats()?.bestStreak ?? 0}</span></div>
            <div class="big">{stats()?.streak ?? 0} {stats()?.streak === 1 ? "day" : "days"}</div>
            <div class="faint" style={{ "font-size": "12px", "margin-bottom": "8px" }}>{stats()?.writtenToday ? "You wrote today ✓" : "Write today to keep it going"}</div>
            <Show when={heat()}><Heatmap days={heat()!} color="var(--data, var(--accent))" cell={10} onPick={(d) => openJournal(d)} label={(d) => `${shortDate(d.date)}: ${d.ratio ? "written" : "no entry"}`} /></Show>
          </div>

          <div class="card">
            <div class="card-h"><G c="↺" /> Linked mentions<span class="more">{backlinks()?.length ?? 0}</span></div>
            <For each={backlinks()} fallback={<div class="faint" style={{ "font-size": "12px" }}>No other page links here yet. Link this day from another with <code>[[{date()}]]</code>.</div>}>
              {(b) => (
                <div role="button" tabindex="0" class="li" onClick={() => (b.date ? openJournal(b.date) : followLink(b.title))}>
                  <div class="d">{b.module === "journal" ? shortDate(b.date!) : b.module}</div>
                  <div class="t">{b.title || b.date}</div>
                  <div class="x">{b.snippet}</div>
                </div>
              )}
            </For>
          </div>

          <Show when={otd()?.length}>
            <div class="card">
              <div class="card-h"><G c="✦" /> On this day</div>
              <For each={otd()}>
                {(o) => (
                  <div role="button" tabindex="0" class="li" onClick={() => openJournal(o.date)}>
                    <div class="d">{parse(o.date).getFullYear()} · {MOODS[(o.mood ?? 3) - 1]}</div>
                    <div class="t">{o.title || "Untitled"}</div>
                    <div class="x">{o.excerpt}</div>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <div class="card">
            <div class="card-h"><G c="✎" /> Prompt<button class="more icon-btn" title="Another prompt" onClick={() => setPrompt(PROMPTS[(PROMPTS.indexOf(prompt()) + 1) % PROMPTS.length])}><G c="↻" /></button></div>
            <div class="prompt-text">“{prompt()}”</div>
            <button class="btn sm" onClick={() => editorApi?.insert(`\n## ${prompt()}\n`)}>Insert into entry</button>
          </div>

          <div class="card">
            <div class="card-h">⊞ Templates<a class="more" style={{ cursor: "pointer" }} onClick={() => api.reveal("Templates")}>edit</a></div>
            <For each={templates()}>{(t) => <button class="tpl" onClick={() => applyTemplate(t.name)}>{t.icon} {t.name}</button>}</For>
            <div class="faint" style={{ "font-size": "11.5px", "margin-top": "6px" }}>Templates are Markdown files in your vault's Templates folder. Use {"{{date}}"}, {"{{weekday}}"}, {"{{yesterday}}"}.</div>
          </div>
        </div>
      </div>
    </section>
  );
}
