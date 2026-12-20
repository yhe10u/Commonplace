// Calendar: Year, Month, Week and Day panes that can be shown side by side.
// All panes share one selected date. Layers (your calendars, iCal
// subscriptions, journal days, collection dates) can be toggled.
import { createMemo, createResource, createSignal, For, onMount, Show } from "solid-js";
import { Counts } from "../components/Counts";
import { Ico } from "../components/Icon";
import { api, type CalEvent, type CalLayer, type HeatDay } from "../lib/api";
import { addDays, isoWeek, MONTHS, monthGrid, parse, shortDate, today, weekStart, ymd } from "../lib/dates";
import { bump, dataVersion, fail, openCollection, openJournal, route, setRoute, toast } from "../lib/store";
import { openMenu } from "../components/ui";
import { startPointerDrag } from "../lib/drag";
import { G } from "../components/Icon";
import { TasksPane } from "../components/TasksPane";
import { type CalCtx, hhmm, loadPrefs, type Pane, PREFS_KEY, type Prefs, PRESETS, toH } from "./calendar/model";
import { YearPane } from "./calendar/YearPane";
import { MonthPane } from "./calendar/MonthPane";
import { DayPane, WeekPane } from "./calendar/WeekDayPanes";
import { EventEditor } from "./calendar/EventEditor";
import { CalendarSettings, newCalendar } from "./calendar/Settings";

export default function Calendar() {
  const [prefs, setPrefsSignal] = createSignal<Prefs>(loadPrefs());
  const setPrefs = (p: Prefs) => { setPrefsSignal(p); localStorage.setItem(PREFS_KEY, JSON.stringify(p)); };
  const sel = () => route().date ?? today();
  const select = (d: string) => setRoute({ ...route(), date: d });
  const [editing, setEditing] = createSignal<{ ev?: CalEvent; draft?: Partial<CalEvent> } | null>(null);
  const [showSettings, setShowSettings] = createSignal(false);
  const [syncing, setSyncing] = createSignal(false);
  const on = () => prefs().on;

  // ---------- data for everything visible ----------
  const range = createMemo(() => {
    const s = sel();
    const parts: [string, string][] = [];
    if (on().year) parts.push([`${s.slice(0, 4)}-01-01`, `${s.slice(0, 4)}-12-31`]);
    if (on().month) { const g = monthGrid(s); parts.push([g[0], g[41]]); }
    if (on().week || on().day) parts.push([weekStart(s), addDays(weekStart(s), 6)]);
    const from = parts.map((p) => p[0]).sort()[0] ?? s;
    const to = parts.map((p) => p[1]).sort().reverse()[0] ?? s;
    return { from, to };
  });
  const [events] = createResource(() => [range().from, range().to, dataVersion()] as const, ([f, t]) => api.calEvents(f, t));
  const [layers, { refetch: refetchLayers }] = createResource(dataVersion, () => api.calLayers());
  /** Layers in tidy rows: your calendars first, then one row per collection with a date field. */
  const layerGroups = () => {
    const all = layers() ?? [];
    const rows: { key: string; label: string; icon?: string; items: CalLayer[] }[] = [
      { key: "calendars", label: "Calendars", items: all.filter((l) => l.kind !== "record") },
    ];
    for (const l of showCollections() ? all.filter((x) => x.kind === "record") : []) {
      const key = l.group ?? l.name;
      const row = rows.find((r) => r.key === key);
      if (row) row.items.push(l); else rows.push({ key, label: key, icon: l.icon, items: [l] });
    }
    return rows;
  };
  const setGroup = (items: CalLayer[], show: boolean) => {
    const ids = items.map((l) => l.id);
    setPrefs({ ...prefs(), hidden: show ? prefs().hidden.filter((x) => !ids.includes(x)) : [...new Set([...prefs().hidden, ...ids])] });
  };
  const [habitHeat] = createResource(() => [range().from, range().to, dataVersion()] as const, ([f, t]) => api.habitHeatmap(f, t));
  const [moods] = createResource(() => (on().year && prefs().yearColor === "mood" ? [`${sel().slice(0, 4)}-01-01`, dataVersion()] as const : null),
    ([y]) => api.journalRange(y, `${y.slice(0, 4)}-12-31`));
  const showCollections = () => prefs().collections !== false;
  const visible = createMemo(() => (events() ?? []).filter((e) => !prefs().hidden.includes(e.layer) && (showCollections() || !e.layer.startsWith("record:"))));
  /** date → events on that day (multi-day events appear on each day) */
  const byDate = createMemo(() => {
    const m = new Map<string, CalEvent[]>();
    for (const e of visible()) {
      const last = e.endDate && e.endDate > e.date ? e.endDate : e.date;
      for (let d = e.date, i = 0; d <= last && i < 400; d = addDays(d, 1), i++) {
        if (!m.has(d)) m.set(d, []);
        m.get(d)!.push(e);
      }
    }
    return m;
  });
  const heat = createMemo(() => new Map((habitHeat() ?? []).map((h: HeatDay) => [h.date, h.ratio])));

  /** Events in the selected week (a multi-day event counts once) and on the selected day; Journal entries aren't events. */
  const weekCount = () => {
    const seen = new Set<string>();
    for (let i = 0; i < 7; i++) for (const e of byDate().get(addDays(weekStart(sel()), i)) ?? []) if (e.layer !== "journal") seen.add(`${e.id}|${e.layer}|${e.date}|${e.start ?? ""}`);
    return seen.size;
  };
  const dayCount = () => (byDate().get(sel()) ?? []).filter((e) => e.layer !== "journal").length;

  // keep calendars fresh: sync subscriptions older than an hour when the calendar opens
  onMount(async () => {
    try {
      const cfg = await api.calConfig();
      const stale = cfg.subscriptions.some((s) => s.enabled && Date.now() / 1000 - s.lastSync > 3600);
      if (stale) { await api.calSync(); bump(); }
    } catch {}
  });
  const syncNow = async () => {
    setSyncing(true);
    try {
      const res = await api.calSync();
      const g = await api.googleStatus().catch(() => null);
      const gr = g?.connected && g.settings.calendars.length ? await api.googleSync().catch((e) => ({ pulled: 0, pushed: 0, removed: 0, errors: [String(e)] })) : null;
      const bad = [...res.filter((r) => !r.ok).map((b) => b.error), ...(gr?.errors ?? [])];
      const n = res.length + (gr ? g!.settings.calendars.length : 0);
      toast(n ? (bad.length ? `Couldn't update: ${bad.join("; ")}` : `Updated ${n} calendar${n > 1 ? "s" : ""}${gr && gr.pulled + gr.pushed + gr.removed ? ` — Google: ${gr.pulled} in, ${gr.pushed} out` : ""}`) : "No subscribed or Google calendars yet", bad.length ? "error" : "info");
      bump();
    } catch (e) { fail(e); } finally { setSyncing(false); }
  };

  // ---------- panes & layout ----------
  const toggle = (p: Pane) => {
    const n = { ...on(), [p]: !on()[p] };
    if (!Object.values(n).some(Boolean)) return;
    setPrefs({ ...prefs(), on: n });
  };
  const applyPanes = (panes: Pane[]) => setPrefs({ ...prefs(), on: { year: panes.includes("year"), month: panes.includes("month"), week: panes.includes("week"), day: panes.includes("day") } });
  const activeKey = () => (["year", "month", "week", "day"] as Pane[]).filter((p) => on()[p]).join(",");
  const allLayouts = () => [...PRESETS, ...prefs().saved];
  const currentLayout = () => allLayouts().find((l) => l.panes.join(",") === activeKey())?.name;
  const saveLayout = async () => {
    const { askText } = await import("../components/Dialog");
    const name = await askText({ title: "Save this layout", placeholder: "e.g. Morning planning", ok: "Save" });
    if (name) setPrefs({ ...prefs(), saved: [...prefs().saved.filter((s) => s.name !== name), { name, panes: activeKey().split(",") as Pane[] }] });
  };
  /** Year and Month stack in one column; Week and Day each get a column. */
  const grid = createMemo(() => {
    const stack = (["year", "month"] as Pane[]).filter((p) => on()[p]);
    const time = (["week", "day"] as Pane[]).filter((p) => on()[p]);
    let cols: Pane[][] = [];
    if (stack.length) cols.push(stack);
    time.forEach((p) => cols.push([p]));
    if (!time.length && stack.length === 2) cols = [["year"], ["month"]];
    const w: Record<Pane, string> = { year: "1.2fr", month: "1.3fr", week: "2.1fr", day: "1fr" };
    let template = cols.map((c) => (c.length > 1 ? "minmax(0,1.25fr)" : cols.length === 1 ? "minmax(0,1fr)" : `minmax(0,${w[c[0]]})`)).join(" ");
    // the to-do list sits on the right, full height
    if (prefs().tasks) template += " minmax(250px,0.8fr)";
    const place: Partial<Record<Pane, { col: number; row: string }>> = {};
    cols.forEach((c, i) => c.forEach((p, j) => (place[p] = { col: i + 1, row: c.length > 1 ? `${j + 1}` : "1 / span 2" })));
    return { template, place, tasksCol: cols.length + 1 };
  });
  const paneStyle = (p: Pane) => ({ "grid-column": String(grid().place[p]?.col ?? 1), "grid-row": grid().place[p]?.row ?? "1" });

  const step = (dir: number) => {
    const s = sel();
    if (on().week || on().day) return select(addDays(s, dir * (on().week ? 7 : 1)));
    if (on().month) { const d = parse(s); return select(ymd(new Date(d.getFullYear(), d.getMonth() + dir, 1))); }
    select(`${Number(s.slice(0, 4)) + dir}${s.slice(4)}`);
  };
  const title = () => {
    const d = parse(sel());
    if (on().week && !on().month && !on().year) {
      const a = parse(weekStart(sel())), b = parse(addDays(weekStart(sel()), 6));
      return `${MONTHS[a.getMonth()].slice(0, 3)} ${a.getDate()} – ${a.getMonth() !== b.getMonth() ? MONTHS[b.getMonth()].slice(0, 3) + " " : ""}${b.getDate()}, ${b.getFullYear()}`;
    }
    return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  };

  // ---------- open / create ----------
  const openEvent = (e: CalEvent) => {
    if (!e.readOnly) return setEditing({ ev: e });
    if (e.layer === "journal") return openJournal(e.date);
    if (e.layer.startsWith("record:") && e.path) return openCollection(e.layer.split(":")[1], e.path);
    setEditing({ ev: e });
  };
  /** Move a (non-repeating, editable) event to another day, keeping its length. */
  const movable = (e: CalEvent) => !e.readOnly && !e.recurring && !!e.path;
  const moveTo = async (e: CalEvent, date: string, startH?: number) => {
    if (!movable(e)) return;
    const days = Math.round((parse(date).getTime() - parse(e.date).getTime()) / 864e5);
    const patch: Partial<CalEvent> = { date, endDate: e.endDate ? addDays(e.endDate, days) : undefined };
    if (startH != null && !e.allDay) {
      const len = Math.max((toH(e.end) || toH(e.start) + 1) - toH(e.start), 0.25);
      const s = Math.max(0, Math.min(startH, 24 - len));
      patch.start = hhmm(s);
      patch.end = hhmm(Math.min(s + len, 23.99));
    }
    if (patch.date === e.date && patch.start === e.start) return;
    try { await api.eventSave({ ...e, ...patch, notes: undefined } as CalEvent); bump(); toast(`Moved “${e.title}” to ${shortDate(date)}${patch.start ? ` ${patch.start}` : ""}`); }
    catch (err) { fail(err); }
  };
  const cantMove = (e: CalEvent) => toast(e.recurring ? "Repeating events: open the event to change its time" : "Events from subscribed calendars and collections can't be moved here");
  /** Drag a chip/pill to another day (Month pane, all-day row). */
  const dragDay = (pe: PointerEvent, e: CalEvent) => {
    if (!movable(e)) return;
    pe.stopPropagation();
    startPointerDrag(pe, { onDrop: (target) => target.startsWith("day:") && moveTo(e, target.slice(4)) });
  };
  const newEvent = (date: string, start?: number) =>
    setEditing({ draft: start == null ? { date, allDay: true } : { date, allDay: false, start: hhmm(start), end: hhmm(Math.min(start + 1, 23.99)) } });

  // keyboard: ← → move, T today, N new event
  onMount(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, [contenteditable], .cm-editor") || e.metaKey || e.ctrlKey || editing()) return;
      if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else if (e.key === "t") { e.preventDefault(); select(today()); }
      else if (e.key === "n") { e.preventDefault(); newEvent(sel(), 9); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });


  /** What the panes get to use. */
  const cx: CalCtx = { sel, select, prefs, setPrefs, toggle, paneStyle, byDate, heat, moods, openEvent, newEvent, dragDay, moveTo, movable, cantMove, editing, setEditing };

  return (
    <section class="view cal" style={{ "max-width": "none", "padding-bottom": "16px" }}>
      <div class="top" style={{ "margin-bottom": "12px" }}>
        <div><h1>Calendar</h1><Counts items={[[weekCount(), "event|events"], `Week ${isoWeek(sel())}`, [dayCount(), `on ${shortDate(sel())}`]]} /></div>
        <div class="acts">
          <button class="btn" disabled={syncing()} onClick={syncNow} title="Sync Google and download subscribed calendars again">{syncing() ? "Updating…" : "↻ Update"}</button>
          <button class="btn" onClick={() => setShowSettings(true)}><G c="⚙" /> Calendars</button>
          <button class="btn pri" onClick={() => newEvent(sel(), 9)} title="N"><G c="＋" /> Event</button>
        </div>
      </div>
      <div class="ctool">
        <div class="vt"><span class="lab">Show</span>
          <For each={["year", "month", "week", "day"] as Pane[]}>
            {(p) => <button class={on()[p] ? "on" : ""} onClick={() => toggle(p)}><span class="bx"><G c="✓" /></span>{p[0].toUpperCase() + p.slice(1)}</button>}
          </For>
          <button class={prefs().tasks ? "on" : ""} onClick={() => setPrefs({ ...prefs(), tasks: !prefs().tasks })} title="A to-do list, saved as Tasks.md in your vault"><span class="bx"><G c="✓" /></span>To-do</button>
        </div>
        <div class="cnav">
          <button class="btn" onClick={() => step(-1)} title="←"><G c="‹" /></button>
          <button class="btn" onClick={() => select(today())} title="T">Today</button>
          <button class="btn" onClick={() => step(1)} title="→"><G c="›" /></button>
          <b>{title()}</b>
        </div>
        <div class="preset">
          <select class="input" value={currentLayout() ?? "__custom"} onChange={(e) => { const l = allLayouts().find((x) => x.name === e.currentTarget.value); if (l) applyPanes(l.panes); }}>
            <For each={allLayouts()}>{(l) => <option value={l.name}>Layout: {l.name}</option>}</For>
            <Show when={!currentLayout()}><option value="__custom">Layout: Custom</option></Show>
          </select>
          <Show when={!currentLayout()}><button class="btn" onClick={saveLayout}>☆ Save layout</button></Show>
          <Show when={prefs().saved.some((s) => s.name === currentLayout())}>
            <button class="icon-btn" title="Delete this saved layout" onClick={() => setPrefs({ ...prefs(), saved: prefs().saved.filter((s) => s.name !== currentLayout()) })}><G c="✕" /></button>
          </Show>
        </div>
      </div>
      <div class="csrc">
        <For each={layerGroups()}>
          {(g) => (
            <div class="csrc-row">
              <button class="csrc-h" title="Hide or show all of these" onClick={() => setGroup(g.items, g.items.every((l) => prefs().hidden.includes(l.id)))}>
                <Show when={g.icon}><Ico v={g.icon!} /></Show>{g.label}
              </button>
              <For each={g.items}>
                {(l) => (
                  <span class={`src ${prefs().hidden.includes(l.id) ? "off" : ""}`} style={{ "--c": l.color || "var(--muted)" }}
                    onClick={() => setPrefs({ ...prefs(), hidden: prefs().hidden.includes(l.id) ? prefs().hidden.filter((x) => x !== l.id) : [...prefs().hidden, l.id] })}
                    onContextMenu={(e) => openMenu(e, [{ label: `Show only ${l.name}`, icon: "◉", action: () => setPrefs({ ...prefs(), hidden: (layers() ?? []).map((x) => x.id).filter((x) => x !== l.id) }) }, { label: "Show all", icon: "☰", action: () => setPrefs({ ...prefs(), hidden: [] }) }])}>
                    <i />{l.sub ?? l.name}
                  </span>
                )}
              </For>
              <Show when={g.key === "calendars"}>
                <button class="src add" title="Add a calendar of your own" onClick={async () => { if (await newCalendar()) refetchLayers(); }}><G c="＋" /> Calendar</button>
                <Show when={(layers() ?? []).some((l) => l.kind === "record")}>
                  <button class={`src add ${showCollections() ? "on" : ""}`} title="Show dates from your collections (books started, projects due…) in the calendar" onClick={() => setPrefs({ ...prefs(), collections: !showCollections() })}>
                    <G c={showCollections() ? "✓" : "＋"} /> Collections
                  </button>
                </Show>
                <span class="linked">Panes linked to {shortDate(sel())}</span>
              </Show>
            </div>
          )}
        </For>
      </div>
      <div class="cgrid" style={{ "grid-template-columns": grid().template }}>
        <Show when={on().year}><YearPane cx={cx} /></Show>
        <Show when={on().month}><MonthPane cx={cx} /></Show>
        <Show when={on().week}><WeekPane cx={cx} /></Show>
        <Show when={on().day}><DayPane cx={cx} /></Show>
        <Show when={prefs().tasks}><TasksPane day={sel()} style={{ "grid-column": String(grid().tasksCol), "grid-row": "1 / span 2" }} onClose={() => setPrefs({ ...prefs(), tasks: false })} /></Show>
      </div>
      <Show when={editing()}>{(ed) => <EventEditor ev={ed().ev} draft={ed().draft} onClose={() => setEditing(null)} />}</Show>
      <Show when={showSettings()}><CalendarSettings onClose={() => { setShowSettings(false); setPrefsSignal(loadPrefs()); refetchLayers(); bump(); }} /></Show>
    </section>
  );
}
