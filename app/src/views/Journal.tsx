// Journal: one Markdown file per day. Fields (mood, energy, tags) live in the
// file's frontmatter; the body is free Markdown with [[links]].
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { Counts } from "../components/Counts";
import { Ico } from "../components/Icon";
import Reader, { ReadToggle, type ReaderApi } from "../components/Reader";
import { api, type Entry, type EntrySummary, type Related, type Template } from "../lib/api";
import { addDays, dateWithYear, distance, isoWeek, longDate, MONTHS, MOODS, parse, relative, shortDate, today, weekStart } from "../lib/dates";
import { bump, dataVersion, externalChange, fail, followLink, go, guardLeaving, openHabit, openJournal, route, setRoute, toast } from "../lib/store";
import { confirmDiscard } from "../lib/discard";
import Editor from "../components/Editor";
import { readerOn, setReaderOn } from "../lib/store";
import { persistedJSON, persistedSet } from "../lib/persisted";
import { OpenModeSwitch, openMode, OverlayBackdrop, OverlayClose, overlayClass, OverlayTools, useOverlay } from "../lib/openMode";
import { Heatmap, MiniCalendar, MoodPicker, openMenu, range } from "../components/ui";
import { ask } from "../components/Dialog";
import TemplateEditor from "../components/TemplateEditor";
import { visibleText } from "../lib/toggles";
import { closeness, ideas, turnOnIdeas, useIdeas } from "../lib/ideas";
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

// ---------- layout: column widths and which widgets show ----------
const WIDGETS = [
  { id: "calendar", label: "Calendar", side: "left" },
  { id: "entries", label: "Search and entries", side: "left" },
  { id: "related", label: "Thought this before", side: "right" },
  { id: "streak", label: "Streak", side: "right" },
  { id: "mentions", label: "Linked mentions", side: "right" },
  { id: "onthisday", label: "On this day", side: "right" },
  { id: "prompt", label: "Prompt", side: "right" },
  { id: "templates", label: "Templates", side: "right" },
] as const;
type WidgetId = (typeof WIDGETS)[number]["id"];
const COLS = { left: 250, right: 280 };
const [cols, saveCols, setCols] = persistedJSON("cp-journal-cols", COLS);
const [hidden, setHidden] = persistedSet("cp-journal-hidden");
const shown = (id: WidgetId) => !hidden().has(id);
const toggleWidget = (id: WidgetId) => {
  const h = new Set(hidden());
  h.has(id) ? h.delete(id) : h.add(id);
  setHidden(h);
};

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
  let readerApi: ReaderApi | undefined;
  const reveal = (a: string) => (readerOn() ? readerApi?.reveal(a) : editorApi?.reveal(a));

  // ---------- load & save ----------
  // an unsaved day is only written once it holds something of yours: picking a
  // template (Blank included) on an empty day doesn't create a file
  const meaningful = (e: Entry) =>
    e.exists || !!e.title.trim() || e.mood != null || e.energy != null || e.tags.length > 0 ||
    (!!e.body.trim() && e.body.trim() !== templateBody.trim());

  /** The last save, so saves run in order and a caller can wait for one already on its way. */
  let saving: Promise<boolean> = Promise.resolve(true);
  let inFlight = 0;
  /** Save what's typed. False means it couldn't be saved and is still only on screen. */
  const flush = (): Promise<boolean> => {
    clearTimeout(timer);
    const e = entry();
    if (dirty && e && !meaningful(e)) { dirty = false; setStatus(""); }
    if (!dirty || !e) return saving.then((ok) => ok || !dirty);
    dirty = false;
    setStatus("saving");
    inFlight++;
    saving = saving.then(async () => {
      try {
        const saved = await api.journalSave(e);
        // keep the live editor text; only take what the backend added (exists/path)
        setEntry((cur) => (cur && cur.date === saved.date ? { ...cur, exists: true, path: saved.path } : cur));
        setStatus("saved");
        bump();
        return true;
      } catch (err) {
        dirty = true;
        setStatus("unsaved");
        fail(err);
        return false;
      } finally { inFlight--; }
    });
    return saving;
  };
  /** Before another day replaces this one: saved, or the user agreed to lose the typing. */
  const savedAll = async () => {
    do { if (!(await flush())) return false; } while (dirty); // more can arrive during a save
    return true;
  };
  const canLeave = async () => {
    if (await savedAll()) return true;
    if (!(await confirmDiscard())) return false;
    dirty = false;
    return true;
  };
  guardLeaving({ blocks: (next) => next.view !== "journal" && (dirty || inFlight > 0), leave: canLeave });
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
    const open = entry()?.date;
    const leaving = !!open && d !== open;
    const stay = () => setRoute({ ...route(), date: open, anchor: undefined });
    // back on the day that still holds unsaved text: keep what is on screen
    if (!leaving && dirty) return;
    if (leaving && !(await canLeave())) return stay();
    try {
      const e = await api.journalGet(d);
      // more may have been typed into the old day while this one was being read
      if (leaving && !(await canLeave())) return stay();
      if (!leaving && dirty) return; // typed while the day was being read again: keep the screen
      templateBody = e.exists ? "" : e.body;
      dirty = false;
      setEntry(e);
      setStatus(e.exists ? "saved" : "");
      setEditorKey(`${d}:${Date.now()}`);
      setCalMonth(d);
      const anchor = route().anchor;
      if (anchor) setTimeout(() => reveal(anchor), 60);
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
    if (dirty) return toast("This entry changed on disk. Your unsaved edits were kept, and the other version is saved in the vault's history (.commonplace/history).");
    load(e.date);
  }, { defer: true }));

  // ---------- side data ----------
  const [list] = createResource(() => [dataVersion(), listLimit()] as const, ([, n]) => api.journalList(n));
  // ---------- filters: words or meaning, a year / month / week, tags ----------
  const [mode, setMode] = createSignal<"words" | "meaning">("words");
  const [period, setPeriod] = createSignal<"any" | "year" | "month" | "week">("any");
  const [anchor, setAnchor] = createSignal(today());
  const [tagsOn, setTagsOn] = createSignal<string[]>([]);
  const [allTags, setAllTags] = createSignal(false);
  const [tagList] = createResource(dataVersion, () => api.journalTags());
  const span = (): { from?: string; to?: string; label: string } => {
    const a = anchor();
    const y = a.slice(0, 4);
    switch (period()) {
      case "year": return { from: `${y}-01-01`, to: `${y}-12-31`, label: y };
      case "month": { const m = a.slice(0, 7); return { from: `${m}-01`, to: addDays(addDays(`${m}-01`, 31).slice(0, 7) + "-01", -1), label: `${MONTHS[parse(a).getMonth()]} ${y}` }; }
      case "week": { const s = weekStart(a); return { from: s, to: addDays(s, 6), label: `Week ${isoWeek(a)} — ${shortDate(s).replace(/^\w+, /, "")} – ${shortDate(addDays(s, 6)).replace(/^\w+, /, "")}, ${s.slice(0, 4)}` }; }
      default: return { label: "" };
    }
  };
  const stepPeriod = (n: number) => {
    const a = parse(anchor());
    if (period() === "year") a.setFullYear(a.getFullYear() + n);
    else if (period() === "month") { a.setDate(1); a.setMonth(a.getMonth() + n); }
    else a.setDate(a.getDate() + 7 * n);
    setAnchor(`${a.getFullYear()}-${String(a.getMonth() + 1).padStart(2, "0")}-${String(a.getDate()).padStart(2, "0")}`);
  };
  const pickPeriod = (p: "any" | "year" | "month" | "week") => { setPeriod(p); setAnchor(date()); };
  const toggleTag = (t: string) => setTagsOn(tagsOn().includes(t) ? tagsOn().filter((x) => x !== t) : [...tagsOn(), t]);
  const filtering = () => query().trim().length >= 2 || period() !== "any" || tagsOn().length > 0;
  const clearFilters = () => { setQuery(""); setPeriod("any"); setTagsOn([]); };
  type Found = EntrySummary & { why?: string };
  const [found] = createResource(
    () => (filtering() ? { q: query().trim(), m: mode(), ...span(), tags: tagsOn(), v: dataVersion() } : null),
    async (f): Promise<Found[]> => {
      const words = f.q.length >= 2 && f.m === "words" ? f.q : "";
      if (f.m === "meaning" && f.q.length >= 2) {
        const [hits, allowed] = await Promise.all([
          api.ideasSearch(f.q),
          f.from || f.tags.length ? api.journalFind({ from: f.from, to: f.to, tags: f.tags, limit: 100000 }) : Promise.resolve(null),
        ]);
        const ok = allowed && new Set(allowed.map((e) => e.date));
        return hits.filter((h) => !ok || ok.has(h.date)).map((h) => ({ date: h.date, path: "", title: h.title, mood: null, energy: null, words: 0, excerpt: h.then }));
      }
      return api.journalFind({ query: words, from: f.from, to: f.to, tags: f.tags, limit: 300 });
    },
  );

  // ---------- idea engine ----------
  useIdeas();
  // re-ask a moment after typing stops, so the list follows what you write
  const [relKey, setRelKey] = createSignal("");
  let relTimer: number | undefined;
  createEffect(on(() => [entry()?.date, entry()?.body, ideas()?.state] as const, ([d, b, st]) => {
    clearTimeout(relTimer);
    if (!d || st !== "ready") return;
    relTimer = window.setTimeout(() => setRelKey(`${d}\u0000${b ?? ""}`), relKey().startsWith(`${d}\u0000`) ? 1500 : 0);
  }));
  onCleanup(() => clearTimeout(relTimer));
  const [related] = createResource(relKey, async (k): Promise<Related[]> => {
    if (!k) return [];
    const [d, body] = k.split("\u0000");
    return api.ideasRelated(d, body);
  });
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

  const words = createMemo(() => (visibleText(entry()?.body ?? "").match(/[\p{L}\p{N}]+/gu) ?? []).length);

  // ---------- actions ----------
  const [editing, setEditing] = createSignal<{ name: string | null; isDefault: boolean } | null>(null);
  const applyTemplate = async (name: string) => {
    const e = entry();
    if (!e) return;
    const body = await api.applyTemplate(name, e.date);
    const blank = !e.body.trim() || e.body.trim() === templateBody.trim();
    if (!body.trim() && !blank) {
      if (!(await ask({ title: "Clear this page?", message: "The blank template empties the entry's text. Title, mood, energy and tags stay.", ok: "Clear", danger: true }))) return;
    }
    if (blank || !body.trim()) {
      if (!e.exists) templateBody = body;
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
    if (!e?.exists || !(await ask({ title: "Delete this entry?", message: `The entry for ${longDate(e.date)} moves to your vault's .commonplace/trash folder.`, ok: "Delete", danger: true }))) return;
    try {
      clearTimeout(timer);
      await api.journalDelete(e.date);
      dirty = false; // only once it is gone
      bump();
      load(e.date);
      toast("Entry moved to .commonplace/trash");
    } catch (err) { fail(err); }
  };
  const templateMenu = (ev: MouseEvent, t: Template) => openMenu(ev, [
    ...(t.path ? [{ label: "Edit…", icon: "✎", action: () => setEditing({ name: t.name, isDefault: t.isDefault }) }] : []),
    { label: t.isDefault ? "New days start with this" : "Use for new days", icon: t.isDefault ? "✓" : "📅", action: async () => {
      if (t.isDefault) return;
      try { await api.templateDefault(t.name); bump(); toast(`New days start with ${t.name}`); } catch (err) { fail(err); }
    } },
    ...(t.path ? [{ sep: true, label: "" }, { label: "Delete…", icon: "🗑", danger: true, action: async () => {
      if (!(await ask({ title: `Delete "${t.name}"?`, message: "The template file moves to your vault's .commonplace/trash folder.", ok: "Delete", danger: true }))) return;
      try { await api.templateDelete(t.name); bump(); } catch (err) { fail(err); }
    } }] : []),
  ]);

  /** Edit templates from the header, for when the Templates card isn't on screen. */
  const editMenu = (ev: MouseEvent) => openMenu(ev, [
    ...(templates() ?? []).filter((t) => t.path).map((t) => ({ label: `Edit ${t.name}`, icon: t.icon || "—", action: () => setEditing({ name: t.name, isDefault: t.isDefault }) })),
    { label: "New template…", icon: "＋", action: () => setEditing({ name: null, isDefault: false }) },
  ]);

  // ---------- layout ----------
  const [layoutOpen, setLayoutOpen] = createSignal(false);
  const showLeft = () => shown("calendar") || shown("entries");
  const showRight = () => WIDGETS.some((w) => w.side === "right" && shown(w.id));
  const resize = (side: "left" | "right") => (e: PointerEvent) => {
    e.preventDefault();
    const start = e.clientX;
    const from = cols()[side];
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    el.classList.add("on");
    document.body.style.cursor = "col-resize";
    const move = (m: PointerEvent) => {
      const dx = (m.clientX - start) * (side === "left" ? 1 : -1);
      const w = Math.round(Math.min(side === "left" ? 440 : 480, Math.max(side === "left" ? 180 : 220, from + dx)));
      setCols({ ...cols(), [side]: w });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.classList.remove("on");
      document.body.style.cursor = "";
      saveCols(cols());
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  const closeLayout = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".jlayout")) setLayoutOpen(false); };
  onMount(() => window.addEventListener("mousedown", closeLayout));
  onCleanup(() => window.removeEventListener("mousedown", closeLayout));

  const nav = (n: number) => openJournal(addDays(date(), n));
  // as a centered window or full screen the entry opens when you pick one, and closes back to the list
  const [ovOpen, setOvOpen] = createSignal(!!route().date);
  // a different day starts at the top
  let scroller: HTMLDivElement | undefined;
  createEffect(on(date, () => { if (scroller) scroller.scrollTop = 0; }));
  const overlay = useOverlay(ovOpen, () => setOvOpen(false));
  const pick = (d: string) => { setOvOpen(true); openJournal(d); };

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
        <div><h1>Journal</h1><Counts items={[[stats()?.entries ?? 0, "entry|entries"]]} /></div>
        <div class="acts">
          <div class="jlayout">
            <button class={`btn ${layoutOpen() ? "on" : ""}`} title="Choose what shows on this page" onClick={() => setLayoutOpen(!layoutOpen())}><G c="▥" /> Layout</button>
            <Show when={layoutOpen()}>
              <div class="jlayout-pop">
                <div class="jlayout-h">Show</div>
                <For each={WIDGETS}>
                  {(w) => (
                    <label class="jlayout-row">
                      <input type="checkbox" checked={shown(w.id)} onChange={() => toggleWidget(w.id)} />
                      <span>{w.label}</span>
                      <span class="faint">{w.side === "left" ? "left" : "right"}</span>
                    </label>
                  )}
                </For>
                <hr />
                <button class="btn ghost sm" onClick={() => saveCols({ ...COLS })}>Reset column widths</button>
                <div class="faint jlayout-tip">Drag the lines between the columns to resize them.</div>
              </div>
            </Show>
          </div>
          <button class={`btn jtpl-btn ${shown("templates") ? "narrow-only" : ""}`} title="Edit your templates" onClick={editMenu}><G c="☰" /> Templates</button>
          <button class="btn" onClick={() => nav(-1)} title="Previous day (⌘[)"><G c="‹" /></button>
          <button class="btn" onClick={() => openJournal(today())} disabled={date() === today()}>Today</button>
          <button class="btn" onClick={() => nav(1)} title="Next day (⌘])"><G c="›" /></button>
        </div>
      </div>
      <div class={`jwrap ${showLeft() ? "" : "no-left"} ${showRight() ? "" : "no-right"}`} style={{ "--jl": `${cols().left}px`, "--jr": `${cols().right}px` }}>
        {/* ---------- left: calendar + entries ---------- */}
        <Show when={showLeft()}>
        <div class="jcol jlist">
          <Show when={shown("calendar")}><MiniCalendar selected={date()} marks={marks()} onPick={(d) => pick(d)} onMonth={setCalMonth} /></Show>
          <Show when={shown("entries")}>
          <div class="jfind">
            <div class="jfind-q">
              <input class="input" placeholder={mode() === "meaning" ? "⌕ Describe an idea or feeling…" : "⌕ Search entries…"} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
              <Show when={ideas()?.state === "ready" || ideas()?.state === "indexing"}>
                <div class="seg jfind-mode">
                  <button class={mode() === "words" ? "on" : ""} title="Find these words" onClick={() => setMode("words")}>Words</button>
                  <button class={mode() === "meaning" ? "on" : ""} title="Find entries about this, in any words" onClick={() => setMode("meaning")}>Meaning</button>
                </div>
              </Show>
            </div>
            <div class="jfind-period">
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
                <For each={(allTags() ? tagList()! : tagList()!.slice(0, 8)).concat(tagsOn().filter((t) => !(allTags() ? tagList()! : tagList()!.slice(0, 8)).some(([x]) => x === t)).map((t) => [t, 0] as [string, number]))}>
                  {([t, n]) => <button class={`chip ${tagsOn().includes(t) ? "on" : ""}`} onClick={() => toggleTag(t)}>#{t}<Show when={n}><span class="faint"> {n}</span></Show></button>}
                </For>
                <Show when={tagList()!.length > 8}><button class="chip ghost" onClick={() => setAllTags(!allTags())}>{allTags() ? "fewer" : `+${tagList()!.length - 8} more`}</button></Show>
              </div>
            </Show>
          </div>
          <Show when={filtering()} fallback={
            <>
              <For each={list()} fallback={<div class="empty">No entries yet. Start writing today.</div>}>
                {(e) => (
                  <div role="button" tabindex="0" class={`li ${e.date === date() ? "on" : ""}`} onClick={() => pick(e.date)}>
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
            <div class="jfind-count">
              <span>{found.loading ? "Searching…" : `${found()?.length ?? 0} ${found()?.length === 1 ? "entry" : "entries"}`}</span>
              <button class="btn ghost sm" onClick={clearFilters}>Clear</button>
            </div>
            <For each={found()} fallback={<Show when={!found.loading}><div class="empty">No matches</div></Show>}>
              {(h) => (
                <div role="button" tabindex="0" class={`li ${h.date === date() ? "on" : ""}`} onClick={() => pick(h.date)}>
                  <div class="d">{dateWithYear(h.date)} <span>{h.mood ? MOODS[h.mood - 1] : ""}</span></div>
                  <div class="t">{h.title || "Untitled"}</div>
                  <div class="x">{h.excerpt.split(/(«[^»]*»)/).map((part) => (part.startsWith("«") ? <span class="hl">{part.slice(1, -1)}</span> : part))}</div>
                </div>
              )}
            </For>
          </Show>
          </Show>
        </div>
        <div class="jresize jl-h" title="Drag to resize. Double-click to reset." onPointerDown={resize("left")} onDblClick={() => saveCols({ ...cols(), left: COLS.left })} />
        </Show>

        {/* ---------- center: the entry ---------- */}
        <Show when={openMode() !== "side"}>
          <div class="editor-col ov-hold"><Show when={!overlay()}><div class="empty" style={{ "margin-top": "40px" }}>Pick a day to open its entry.</div></Show></div>
        </Show>
        <OverlayBackdrop show={overlay()} onClick={() => setOvOpen(false)} />
        <div class={`editor-col ${entry() ? "pin" : ""} ${overlayClass(overlay(), true)}`} role={overlay() ? "dialog" : undefined} aria-modal={overlay() ? "true" : undefined} aria-label={overlay() ? "Journal entry" : undefined}>
          <Show when={entry()}>
            {(e) => (
              <div class="editor-inner">
                <div class="jdate">
                  {longDate(e().date)} — Week {isoWeek(e().date)}
                  <Show when={e().date !== today()}><span class="faint" style={{ "text-transform": "none", "letter-spacing": 0, "font-weight": 400 }}>({relative(e().date)})</span></Show>
                  <ReadToggle class="spacer" />
                  <OverlayTools show={overlay()} prev={() => nav(-1)} next={() => nav(1)} prevTitle="Previous day" nextTitle="Next day" />
                  <OpenModeSwitch />
                  <OverlayClose show={overlay()} onClick={() => setOvOpen(false)} />
                  <button class="icon-btn" title="More" onClick={(ev) => openMenu(ev, [
                    { label: "Show file in Finder", icon: "📁", action: () => e().exists ? api.reveal(e().path) : toast("Not saved yet") },
                    { label: "Copy link to this day", icon: "⧉", action: () => navigator.clipboard.writeText(`[[${e().date}]]`) },
                    { sep: true, label: "" },
                    { label: "Delete entry", icon: "🗑", danger: true, action: remove },
                  ])}><G c="⋯" /></button>
                </div>
                <div class="ov-scroll" ref={scroller}>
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
                      {(h) => <span class="chip link" onClick={() => openHabit(h.id)}><Ico v={h.icon} /> {h.name}</span>}
                    </For>
                    <button class="btn ghost sm" onClick={() => go("habits", { date: e().date })}>log habits →</button>
                  </span>
                </div>
                <Show when={readerOn()}>
                  <Reader value={e().body} onFollow={followLink} onEdit={() => setReaderOn(false)} ref={(a) => (readerApi = a)} empty="Nothing written for this day." />
                </Show>
                <div style={{ display: readerOn() ? "none" : "block" }}>
                <Editor
                  toolbar
                  value={e().body}
                  docKey={editorKey()}
                  onChange={(body) => change({ body })}
                  onFollow={followLink}
                  pageTitle={e().date}
                  placeholder="Write about your day. Type / for commands, [[ to link a day or a habit."
                  ref={(a) => (editorApi = a)}
                />
                </div>
                </div>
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
        <Show when={showRight()}>
        <div class="jresize jr-h" title="Drag to resize. Double-click to reset." onPointerDown={resize("right")} onDblClick={() => saveCols({ ...cols(), right: COLS.right })} />
        <div class="jcol jside">
          <Show when={shown("related")}>
          <div class="card">
            <div class="card-h"><G c="✦" /> Thought this before
              <Show when={ideas()?.state === "ready" && related()?.length}><span class="more">{related()!.length}</span></Show>
            </div>
            <Show when={ideas()?.state === "ready"} fallback={
              <Show when={ideas()?.enabled && ideas()?.state !== "error"} fallback={
                <>
                  <div class="faint rel-intro">Finds older entries where you had the same idea or realisation, even in different words.</div>
                  <Show when={ideas()?.state === "error"}><div class="rel-err">{ideas()!.error}</div></Show>
                  <button class="btn sm" onClick={turnOnIdeas}>{ideas()?.state === "error" ? "Try again" : "Turn on"}</button>
                  <div class="faint rel-intro" style={{ "margin-top": "6px" }}>Downloads a 23 MB language model once. It runs on this Mac; your entries never leave it.</div>
                </>
              }>
                <div class="faint rel-intro">
                  {ideas()?.state === "loading" ? "Getting the language model ready…" : `Reading your entries… ${ideas()?.done ?? 0} of ${ideas()?.total ?? 0}`}
                </div>
                <Show when={ideas()?.state === "indexing" && ideas()!.total}>
                  <div class="rel-bar"><i style={{ width: `${(100 * ideas()!.done) / ideas()!.total}%` }} /></div>
                </Show>
              </Show>
            }>
              <For each={related()} fallback={<div class="faint rel-intro">{related.loading ? "Looking…" : "Nothing close yet. Write a little more, or this may be a new thought."}</div>}>
                {(r) => (
                  <div role="button" tabindex="0" class="li rel" onClick={() => pick(r.date)} title={`Lines up with what you wrote here: “${r.now}”`}>
                    <div class="d">{dateWithYear(r.date)} — {distance(r.date, date())}<span class="rel-score">{closeness(r.score)}</span></div>
                    <Show when={r.title}><div class="t">{r.title}</div></Show>
                    <div class="x rel-then">“{r.then}”</div>
                  </div>
                )}
              </For>
            </Show>
          </div>
          </Show>

          <Show when={shown("streak")}>
          <div class="card">
            <div class="card-h"><G c="🔥" /> Streak<span class="more">best {stats()?.bestStreak ?? 0}</span></div>
            <div class="big">{stats()?.streak ?? 0} {stats()?.streak === 1 ? "day" : "days"}</div>
            <div class="faint" style={{ "font-size": "12px", "margin-bottom": "8px" }}>{stats()?.writtenToday ? "You wrote today ✓" : "Write today to keep it going"}</div>
            <Show when={heat()}><Heatmap days={heat()!} color="var(--data, var(--accent))" cell={10} onPick={(d) => pick(d)} label={(d) => `${shortDate(d.date)}: ${d.ratio ? "written" : "no entry"}`} /></Show>
          </div>
          </Show>

          <Show when={shown("mentions")}>
          <div class="card">
            <div class="card-h"><G c="↺" /> Linked mentions<span class="more">{backlinks()?.length ?? 0}</span></div>
            <For each={backlinks()} fallback={<div class="faint" style={{ "font-size": "12px" }}>No links yet</div>}>
              {(b) => (
                <div role="button" tabindex="0" class="li" onClick={() => (b.date ? pick(b.date) : followLink(b.title))}>
                  <div class="d">{b.module === "journal" ? shortDate(b.date!) : b.module}</div>
                  <div class="t">{b.title || b.date}</div>
                  <div class="x">{b.snippet}</div>
                </div>
              )}
            </For>
          </div>

          </Show>

          <Show when={shown("onthisday") && otd()?.length}>
            <div class="card">
              <div class="card-h"><G c="✦" /> On this day</div>
              <For each={otd()}>
                {(o) => (
                  <div role="button" tabindex="0" class="li" onClick={() => pick(o.date)}>
                    <div class="d">{parse(o.date).getFullYear()} — {MOODS[(o.mood ?? 3) - 1]}</div>
                    <div class="t">{o.title || "Untitled"}</div>
                    <div class="x">{o.excerpt}</div>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={shown("prompt")}>
          <div class="card">
            <div class="card-h"><G c="✎" /> Prompt<button class="more icon-btn" title="Another prompt" onClick={() => setPrompt(PROMPTS[(PROMPTS.indexOf(prompt()) + 1) % PROMPTS.length])}><G c="↻" /></button></div>
            <div class="prompt-text">“{prompt()}”</div>
            <button class="btn sm" onClick={() => editorApi?.insert(`\n## ${prompt()}\n`)}>Insert into entry</button>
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
                  <button class="tpl" onClick={() => applyTemplate(t.name)} title={t.path ? `Add "${t.name}" to this entry` : "Empty the page"}>
                    <span class="tpl-ic">{t.path ? (t.icon ? <Ico v={t.icon} /> : "—") : "▢"}</span>
                    <span class="tpl-nm">{t.name}</span>
                    <Show when={t.isDefault}><span class="tpl-def">new days</span></Show>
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
        </div>
        </Show>
      </div>
      <Show when={editing()}>{(ed) => <TemplateEditor name={ed().name} isDefault={ed().isDefault} onClose={() => setEditing(null)} />}</Show>
    </section>
  );
}
