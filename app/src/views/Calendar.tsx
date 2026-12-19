// Calendar: Year, Month, Week and Day panes that can be shown side by side.
// All panes share one selected date. Layers (your calendars, iCal
// subscriptions, journal days, collection dates) can be toggled.
import { createEffect, createMemo, createResource, createSignal, For, on, onMount, Show } from "solid-js";
import { Counts } from "../components/Counts";
import { Ico } from "../components/Icon";
import { api, type CalConfig, type CalEvent, type CalLayer, type GoogleCal, type GoogleSettings, type HeatDay, type LinkedCal } from "../lib/api";
import { addDays, DAYS, isoWeek, MONTHS, MOODS, monthGrid, parse, shortDate, today, wd, weekStart, ymd } from "../lib/dates";
import { bump, dataVersion, fail, followLink, openCollection, openJournal, route, setRoute, toast } from "../lib/store";
import { Modal, openMenu } from "../components/ui";
import { ask, askText } from "../components/Dialog";
import { startPointerDrag } from "../lib/drag";
import { G } from "../components/Icon";
import { tabIndent } from "../lib/tabIndent";
import { TasksPane } from "../components/TasksPane";

type Pane = "year" | "month" | "week" | "day";
interface Prefs { on: Record<Pane, boolean>; tasks?: boolean; collections?: boolean; hidden: string[]; yearColor: "habits" | "mood" | "events"; saved: { name: string; panes: Pane[] }[] }
const PRESETS: { name: string; panes: Pane[] }[] = [
  { name: "Everything", panes: ["year", "month", "week", "day"] },
  { name: "Planning", panes: ["year", "month"] },
  { name: "Month, week & day", panes: ["month", "week", "day"] },
  { name: "Weekly review", panes: ["month", "week"] },
  { name: "Focus", panes: ["week", "day"] },
  { name: "Month + Day", panes: ["month", "day"] },
  { name: "Today", panes: ["day"] },
];
const PREFS_KEY = "cp-calendar";
const loadPrefs = (): Prefs => {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "");
    if (p?.on) return { hidden: [], yearColor: "habits", saved: [], ...p };
  } catch {}
  return { on: { year: false, month: true, week: true, day: true }, hidden: [], yearColor: "habits", saved: [] };
};

const H0 = 0, H1 = 24, RH = 40; // timeline hours and row height
const toH = (t?: string) => { if (!t) return 0; const [h, m] = t.split(":").map(Number); return h + m / 60; };
const fmtH = (h: number) => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); return `${(hh % 12) || 12}${mm ? ":" + String(mm).padStart(2, "0") : ""}${hh < 12 ? "a" : "p"}`; };
/** Hour label for the timeline's side, e.g. "9 AM", "12 PM". */
const hourLabel = (h: number) => `${(h % 12) || 12} ${h < 12 || h === 24 ? "AM" : "PM"}`;
const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (h: number) => `${pad(Math.floor(h) % 24)}:${pad(Math.round((h % 1) * 60))}`;
const nowH = () => { const d = new Date(); return d.getHours() + d.getMinutes() / 60; };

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

  // ---------- panes ----------
  const YearPane = () => {
    const y = () => Number(sel().slice(0, 4));
    const moodMap = createMemo(() => new Map((moods() ?? []).map((m) => [m.date, m.mood])));
    const bg = (d: string) => {
      const mode = prefs().yearColor;
      if (mode === "habits") { const r = heat().get(d); return r == null ? "" : `color-mix(in srgb, var(--green) ${Math.round(r * 70)}%, transparent)`; }
      if (mode === "mood") { const m = moodMap().get(d); return m == null ? "" : `color-mix(in srgb, var(--rose) ${m * 14}%, transparent)`; }
      const n = byDate().get(d)?.length ?? 0;
      return n ? `color-mix(in srgb, var(--blue) ${Math.min(70, 15 + n * 15)}%, transparent)` : "";
    };
    const ws = () => weekStart(sel());
    return (
      <div class="cal-pane" style={paneStyle("year")}>
        <header>Year <b>{y()}</b>
          <select class="pane-sel" value={prefs().yearColor} onChange={(e) => setPrefs({ ...prefs(), yearColor: e.currentTarget.value as Prefs["yearColor"] })} title="What the colors show">
            <option value="habits">Color: habits</option><option value="mood">Color: mood</option><option value="events">Color: events</option>
          </select>
          <span class="x" onClick={() => toggle("year")}><G c="✕" /></span>
        </header>
        <div class="pbody" ref={(el) => setTimeout(() => el.querySelector(".ym h5.cur")?.parentElement?.scrollIntoView({ block: "nearest" }), 30)}>
          <div class="yg">
            <For each={MONTHS}>
              {(mn, m) => {
                const first = () => `${y()}-${pad(m() + 1)}-01`;
                const days = () => new Date(y(), m() + 1, 0).getDate();
                return (
                  <div class="ym">
                    <h5 class={m() === parse(sel()).getMonth() ? "cur" : ""} onClick={() => select(first())}>{mn}</h5>
                    <div class="dd">
                      <For each={DAYS}>{(d) => <span class="dn">{d[0]}</span>}</For>
                      <For each={Array(wd(first())).fill(0)}>{() => <span />}</For>
                      <For each={Array.from({ length: days() }, (_, i) => `${y()}-${pad(m() + 1)}-${pad(i + 1)}`)}>
                        {(d) => (
                          <span class="d" style={{ background: bg(d) }} classList={{ sel: d === sel(), wk: d >= ws() && d <= addDays(ws(), 6), ev: prefs().yearColor !== "events" && !!byDate().get(d)?.some((e) => e.layer !== "journal"), t: d === today() }}
                            onClick={() => select(d)} title={`${shortDate(d)}${byDate().get(d)?.length ? ` — ${byDate().get(d)!.length} events` : ""}`}>
                            {Number(d.slice(8))}
                          </span>
                        )}
                      </For>
                    </div>
                  </div>
                );
              }}
            </For>
          </div>
        </div>
      </div>
    );
  };

  const MonthPane = () => {
    const ws = () => weekStart(sel());
    return (
      <div class="cal-pane" style={paneStyle("month")}>
        <header>Month <b>{MONTHS[parse(sel()).getMonth()]} {sel().slice(0, 4)}</b><span class="x" onClick={() => toggle("month")}><G c="✕" /></span></header>
        <div class="pbody flush">
          <div class="mhd"><For each={DAYS}>{(d) => <span>{d}</span>}</For></div>
          <div class="mg">
            <For each={monthGrid(sel())}>
              {(d) => {
                const list = () => byDate().get(d) ?? [];
                return (
                  <div class="mc" data-drop={`day:${d}`} classList={{ o: d.slice(0, 7) !== sel().slice(0, 7), today: d === today(), sel: d === sel(), wk: d !== sel() && d >= ws() && d <= addDays(ws(), 6) }}
                    onClick={() => select(d)} onDblClick={() => newEvent(d)}>
                    <span class="n">{Number(d.slice(8))}</span>
                    <For each={list().slice(0, 3)}>
                      {(e) => <span class="mchip" style={{ "--c": e.color }} onPointerDown={(pe) => dragDay(pe, e)} onClick={(ev) => { ev.stopPropagation(); openEvent(e); }} title={e.title}>{e.start && e.date === d ? fmtH(toH(e.start)) + " " : ""}{e.title}</span>}
                    </For>
                    <Show when={list().length > 3}><span class="more">+{list().length - 3} more</span></Show>
                    <div class="mdots"><For each={list().slice(0, 5)}>{(e) => <i style={{ background: e.color }} />}</For></div>
                  </div>
                );
              }}
            </For>
          </div>
        </div>
      </div>
    );
  };

  /** Timed events of one day, laid out in side-by-side lanes when they overlap. */
  const lanes = (list: CalEvent[]) => {
    const timed = list.filter((e) => !e.allDay && e.start).map((e) => ({ e, s: toH(e.start), en: Math.max(toH(e.end) || toH(e.start) + 1, toH(e.start) + 0.25) }))
      .sort((a, b) => a.s - b.s || b.en - a.en);
    const out: { e: CalEvent; s: number; en: number; lane: number; lanes: number }[] = [];
    let cluster: typeof out = [];
    let clusterEnd = -1;
    const flush = () => { const n = Math.max(1, ...cluster.map((c) => c.lane + 1)); cluster.forEach((c) => (c.lanes = n)); out.push(...cluster); cluster = []; };
    for (const t of timed) {
      if (t.s >= clusterEnd) { flush(); clusterEnd = -1; }
      const used = new Set(cluster.filter((c) => c.en > t.s).map((c) => c.lane));
      let lane = 0;
      while (used.has(lane)) lane++;
      cluster.push({ ...t, lane, lanes: 1 });
      clusterEnd = Math.max(clusterEnd, t.en);
    }
    flush();
    return out;
  };

  const Timeline = (p: { days: string[]; summary?: boolean }) => {
    let body!: HTMLDivElement;
    const cols = () => `48px repeat(${p.days.length}, minmax(0, 1fr))`;
    onMount(() => { body.parentElement!.scrollTop = (Math.max(nowH(), 8) - 1.5) * RH; });
    /** Drag a timed event: up/down changes the time (15-minute steps), sideways the day. */
    const dragTimed = (pe: PointerEvent, ev: CalEvent, startH: number) => {
      if (pe.button !== 0) return;
      pe.stopPropagation();
      if (!movable(ev)) {
        // explain once if someone tries to drag something that can't move
        const watch = (m: PointerEvent) => { if (Math.hypot(m.clientX - pe.clientX, m.clientY - pe.clientY) > 12) { cantMove(ev); stop(); } };
        const stop = () => { window.removeEventListener("pointermove", watch); window.removeEventListener("pointerup", stop); };
        window.addEventListener("pointermove", watch);
        window.addEventListener("pointerup", stop);
        return;
      }
      const el = pe.currentTarget as HTMLElement;
      const x0 = pe.clientX, y0 = pe.clientY;
      let moved = false;
      const target = (x: number, y: number) => {
        const col = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest(".tcol") as HTMLElement | null;
        return col?.dataset.date ?? ev.date;
      };
      const snap = (dy: number) => Math.round((dy / RH) * 4) / 4;
      const move = (m: PointerEvent) => {
        if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return;
        moved = true;
        el.style.pointerEvents = "none";
        el.style.zIndex = "5";
        el.style.translate = `${m.clientX - x0}px ${snap(m.clientY - y0) * RH}px`;
        el.style.boxShadow = "var(--shadow)";
      };
      const up = (u: PointerEvent) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (!moved) return;
        const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
        const date = target(u.clientX, u.clientY);
        el.style.translate = ""; el.style.pointerEvents = ""; el.style.zIndex = ""; el.style.boxShadow = "";
        moveTo(ev, date, startH + snap(u.clientY - y0));
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };
    /** Drag on an empty part of a day to sketch a time block (15-minute steps), like Google Calendar. */
    const [ghost, setGhost] = createSignal<{ d: string; a: number; b: number; live: boolean } | null>(null);
    createEffect(() => { const g = ghost(); if (g && !g.live && !editing()) setGhost(null); });
    const dragNew = (pe: PointerEvent, d: string) => {
      if (pe.button !== 0 || (pe.target as HTMLElement).closest(".ev")) return;
      const col = pe.currentTarget as HTMLElement;
      const scroller = body.parentElement!;
      const at = (y: number) => ((y - col.getBoundingClientRect().top) / RH);
      const anchor = Math.max(0, Math.min(23.75, Math.floor(at(pe.clientY) * 4) / 4));
      const y0 = pe.clientY;
      let moved = false, lastY = y0;
      const span = (y: number) => {
        const h = Math.max(0, Math.min(24, Math.round(at(y) * 4) / 4));
        return h > anchor ? [anchor, h] : [Math.min(h, anchor), anchor + 0.25];
      };
      const show = (y: number) => { const [a, b] = span(y); setGhost({ d, a, b, live: true }); };
      const move = (m: PointerEvent) => {
        lastY = m.clientY;
        if (!moved && Math.abs(m.clientY - y0) < 6) return;
        if (!moved) document.body.classList.add("tl-sketching");
        moved = true;
        // scroll the timeline when the pointer nears its top or bottom
        const r = scroller.getBoundingClientRect();
        if (m.clientY > r.bottom - 28) scroller.scrollTop += 12;
        else if (m.clientY < r.top + 28) scroller.scrollTop -= 12;
        show(m.clientY);
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        document.body.classList.remove("tl-sketching");
        if (!moved) return;
        const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
        const [a, b] = span(lastY);
        setGhost({ d, a, b, live: false });
        setEditing({ draft: { date: d, allDay: false, start: hhmm(a), end: hhmm(Math.min(b, 23.99)) } });
      };
      pe.preventDefault();
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };
    const clickSlot = (e: MouseEvent, d: string) => {
      if ((e.target as HTMLElement).closest(".ev")) return;
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const h = Math.floor(((e.clientY - r.top) / RH) * 2) / 2; // half-hour steps
      newEvent(d, Math.min(23, h));
    };
    return (
      <>
        <Show when={p.days.length > 1}>
          <div class="tlh" style={{ "grid-template-columns": cols() }}>
            <span />
            <For each={p.days}>{(d, i) => <span class={`${d === today() ? "today" : ""} ${d === sel() ? "sel" : ""}`} onClick={() => select(d)}>{DAYS[i()]}<b>{Number(d.slice(8))}</b></span>}</For>
          </div>
        </Show>
        <div class="tla" style={{ "grid-template-columns": cols() }}>
          <span class="lbl">all-day</span>
          <For each={p.days}>
            {(d) => (
              <span data-drop={`day:${d}`} onDblClick={() => newEvent(d)}>
                <For each={(byDate().get(d) ?? []).filter((e) => e.allDay)}>{(e) => <span class="pill" style={{ "--c": e.color }} onPointerDown={(pe) => dragDay(pe, e)} onClick={() => openEvent(e)} title={`${e.title} — ${e.calendar}`}>{e.layer === "journal" ? "✎ " : ""}{e.title}</span>}</For>
                <Show when={d <= today() && heat().get(d) != null}><span class="pill hb" style={{ "--c": "var(--green)" }} title="Habits done"><G c="◉" /> {Math.round(heat().get(d)! * 100)}%</span></Show>
              </span>
            )}
          </For>
        </div>
        <div class="tlb" ref={body} style={{ "grid-template-columns": cols(), height: `${(H1 - H0) * RH}px`, "--rh": `${RH}px` }}>
          <div class="hrs"><For each={Array.from({ length: H1 - H0 - 1 }, (_, i) => i + 1)}>{(h) => <span style={{ top: `${h * RH}px` }}>{hourLabel(h)}</span>}</For></div>
          <For each={p.days}>
            {(d) => (
              <div class={`tcol ${d === today() ? "today" : ""}`} data-date={d} onPointerDown={(pe) => dragNew(pe, d)} onClick={(e) => clickSlot(e, d)}>
                <For each={lanes(byDate().get(d) ?? [])}>
                  {(x) => (
                    <div class="ev" classList={{ movable: movable(x.e) }} onPointerDown={(pe) => dragTimed(pe, x.e, x.s)} style={{ top: `${x.s * RH + 1}px`, height: `${Math.max((x.en - x.s) * RH - 3, 16)}px`, left: `calc(${(x.lane / x.lanes) * 100}% + 2px)`, width: `calc(${100 / x.lanes}% - 4px)`, "--c": x.e.color }}
                      onClick={() => openEvent(x.e)} title={`${x.e.title}\n${x.e.start}–${x.e.end ?? ""} — ${x.e.calendar}${x.e.location ? "\n" + x.e.location : ""}`}>
                      {x.e.recurring ? "↻ " : ""}{x.e.title}
                      <Show when={x.en - x.s >= 0.75}><small>{fmtH(x.s)} – {fmtH(x.en)}{x.e.location ? ` — ${x.e.location}` : ""}</small></Show>
                    </div>
                  )}
                </For>
                <Show when={ghost()?.d === d ? ghost() : null}>
                  {(g) => <div class="tl-new" style={{ top: `${g().a * RH + 1}px`, height: `${Math.max((g().b - g().a) * RH - 3, 8)}px` }}><b>(No title)</b><small>{fmtH(g().a)} – {fmtH(g().b)}</small></div>}
                </Show>
                <Show when={d === today()}><div class="now" style={{ top: `${nowH() * RH}px` }} /></Show>
              </div>
            )}
          </For>
        </div>
      </>
    );
  };

  const WeekPane = () => {
    const days = () => Array.from({ length: 7 }, (_, i) => addDays(weekStart(sel()), i));
    return (
      <div class="cal-pane" style={paneStyle("week")}>
        <header>Week <b>{shortDate(days()[0])} – {shortDate(days()[6])}</b><span class="x" onClick={() => toggle("week")}><G c="✕" /></span></header>
        <div class="pbody flush tl-scroll"><Timeline days={days()} /></div>
      </div>
    );
  };

  const DayPane = () => {
    const [entry] = createResource(() => [sel(), dataVersion()] as const, ([d]) => api.journalGet(d));
    const [done] = createResource(() => [sel(), dataVersion()] as const, ([d]) => api.habitsDoneOn(d));
    return (
      <div class="cal-pane" style={paneStyle("day")}>
        <header>Day <b>{parse(sel()).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</b><span class="x" onClick={() => toggle("day")}><G c="✕" /></span></header>
        <div class="dsum">
          <div role="button" tabindex="0" onClick={() => openJournal(sel())}>
            <small><G c="✎" /> Journal</small>
            <b>{entry()?.exists ? (entry()!.title || "Entry written") : sel() > today() ? "Not yet" : "No entry"}</b>
            <Show when={entry()?.mood}> {MOODS[entry()!.mood! - 1]}</Show>
          </div>
          <div>
            <small><G c="◉" /> Habits</small>
            <b>{heat().get(sel()) == null ? (sel() > today() ? "Upcoming" : "—") : `${done()?.length ?? 0} done`}</b>
            <div class="hd"><For each={done()}>{(h) => <span title={h.name}><Ico v={h.icon} /></span>}</For></div>
          </div>
        </div>
        <div class="pbody flush tl-scroll"><Timeline days={[sel()]} /></div>
      </div>
    );
  };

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
        <Show when={on().year}><YearPane /></Show>
        <Show when={on().month}><MonthPane /></Show>
        <Show when={on().week}><WeekPane /></Show>
        <Show when={on().day}><DayPane /></Show>
        <Show when={prefs().tasks}><TasksPane day={sel()} style={{ "grid-column": String(grid().tasksCol), "grid-row": "1 / span 2" }} onClose={() => setPrefs({ ...prefs(), tasks: false })} /></Show>
      </div>
      <Show when={editing()}>{(ed) => <EventEditor ev={ed().ev} draft={ed().draft} onClose={() => setEditing(null)} />}</Show>
      <Show when={showSettings()}><CalendarSettings onClose={() => { setShowSettings(false); setPrefsSignal(loadPrefs()); refetchLayers(); bump(); }} /></Show>
    </section>
  );
}

// ---------- event editor ----------
const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
interface RepeatState { freq: "" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"; days: string[]; until: string; interval: number; raw?: string }
const parseRepeat = (r?: string): RepeatState => {
  if (!r) return { freq: "", days: [], until: "", interval: 1 };
  const parts = Object.fromEntries(r.split(";").map((p) => p.split("=") as [string, string]));
  const until = parts.UNTIL ? `${parts.UNTIL.slice(0, 4)}-${parts.UNTIL.slice(4, 6)}-${parts.UNTIL.slice(6, 8)}` : "";
  return { freq: parts.FREQ as RepeatState["freq"], days: parts.BYDAY ? parts.BYDAY.split(",") : [], until, interval: Number(parts.INTERVAL ?? 1), raw: parts.COUNT || Object.keys(parts).some((k) => !["FREQ", "INTERVAL", "BYDAY", "UNTIL", "WKST"].includes(k)) || /\d/.test(parts.BYDAY ?? "") ? r : undefined };
};
const buildRepeat = (s: RepeatState) => {
  if (!s.freq) return "";
  if (s.raw) return s.raw; // keep rules this editor can't show (e.g. COUNT) as they were
  let r = `FREQ=${s.freq}`;
  if (s.interval > 1) r += `;INTERVAL=${s.interval}`;
  if (s.freq === "WEEKLY" && s.days.length) r += `;BYDAY=${WEEKDAY_CODES.filter((d) => s.days.includes(d)).join(",")}`;
  if (s.until) r += `;UNTIL=${s.until.replace(/-/g, "")}`;
  return r;
};

function EventEditor(p: { ev?: CalEvent; draft?: Partial<CalEvent>; onClose: () => void }) {
  const [cfg, { refetch: refetchCfg }] = createResource(() => api.calConfig());
  const [e, setE] = createSignal<Partial<CalEvent>>({ title: "", allDay: false, calendar: "", location: "", notes: "", ...p.draft, ...(p.ev ?? {}) });
  const [rep, setRep] = createSignal<RepeatState>(parseRepeat(p.ev?.repeat));
  const [untilOpen, setUntilOpen] = createSignal(false);
  const [endOpen, setEndOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const occurrence = p.ev?.date;
  const set = (patch: Partial<CalEvent>) => setE({ ...e(), ...patch });
  // existing local events: load notes and the series' first date from the file
  if (p.ev?.path && !p.ev.readOnly) {
    api.eventGet(p.ev.path).then((full) => { setE({ ...e(), ...full, date: full.date }); setRep(parseRepeat(full.repeat)); }).catch(fail);
  }
  createEffect(on(cfg, (c) => { if (c && !e().calendar) set({ calendar: c.calendars[0]?.name ?? "" }); }));
  const ro = () => !!p.ev?.readOnly;

  const save = async () => {
    const v = e();
    if (!v.title?.trim()) return toast("Give the event a title");
    if (!v.allDay && v.start && v.end && v.end <= v.start && !v.endDate) return toast("The end time is before the start time");
    setBusy(true);
    try {
      await api.eventSave({ ...v, title: v.title!.trim(), date: v.date!, repeat: buildRepeat(rep()), endDate: v.endDate || undefined } as CalEvent);
      bump();
      p.onClose();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };
  const remove = async () => {
    const v = e();
    if (!v.path) return;
    if (v.repeat && occurrence) {
      const only = await ask({ title: `Delete “${v.title}”?`, message: "This event repeats. Skip just this one, or delete every occurrence?", ok: `Skip ${shortDate(occurrence)} only` });
      if (only) { await api.eventSkip(v.path, occurrence).catch(fail); bump(); return p.onClose(); }
      if (!(await ask({ title: "Delete every occurrence?", message: "The event file moves to your vault's .commonplace/trash folder.", ok: "Delete all", danger: true }))) return;
    } else if (!(await ask({ title: `Delete “${v.title}”?`, message: "The event file moves to your vault's .commonplace/trash folder.", ok: "Delete", danger: true }))) return;
    try { await api.eventDelete(v.path); bump(); p.onClose(); } catch (err) { fail(err); }
  };
  const color = () => cfg()?.calendars.find((c) => c.name === e().calendar)?.color ?? "var(--data, var(--accent))";

  return (
    <Modal title={<><span class="cdot" style={{ background: ro() ? p.ev!.color : e().color || color() }} />{ro() ? p.ev!.title : p.ev ? "Edit event" : "New event"}</>} onClose={p.onClose} width={480}>
      <Show when={!ro()} fallback={
        <div class="ro-event">
          <p><b>{shortDate(p.ev!.date)}</b>{p.ev!.endDate ? ` – ${shortDate(p.ev!.endDate)}` : ""} {p.ev!.allDay ? "— all day" : `— ${p.ev!.start} – ${p.ev!.end}`}</p>
          <Show when={p.ev!.location}><p class="muted">📍 {p.ev!.location}</p></Show>
          <p class="faint">From {p.ev!.calendar}{p.ev!.recurring ? " — repeats" : ""}. Subscribed calendars are read-only here; change the event in Google Calendar (or wherever it comes from).</p>
          <div class="foot">
            <button class="btn" onClick={() => { navigator.clipboard.writeText(`${p.ev!.title} — ${shortDate(p.ev!.date)} ${p.ev!.start ?? ""}`); toast("Copied"); }}>Copy</button>
            <button class="btn pri spacer" onClick={() => { followLink(p.ev!.date); p.onClose(); }}>Open that day's journal</button>
          </div>
        </div>
      }>
        <input class="title-input" style={{ "font-size": "22px", margin: "0 0 12px" }} placeholder="Event title" value={e().title ?? ""} onInput={(x) => set({ title: x.currentTarget.value })}
          ref={(el) => !p.ev && queueMicrotask(() => el.focus())} onKeyDown={(x) => x.key === "Enter" && save()} />
        <div class="row" style={{ "margin-bottom": "10px", "flex-wrap": "wrap" }}>
          <input class="input" type="date" style={{ width: "150px" }} value={e().date ?? ""} onInput={(x) => set({ date: x.currentTarget.value })} />
          <Show when={!e().allDay}>
            <input class="input" type="time" style={{ width: "110px" }} value={e().start ?? "09:00"} onInput={(x) => set({ start: x.currentTarget.value })} />
            <span class="faint">to</span>
            <input class="input" type="time" style={{ width: "110px" }} value={e().end ?? "10:00"} onInput={(x) => set({ end: x.currentTarget.value })} />
          </Show>
          <label class="check" style={{ margin: 0 }}><input type="checkbox" checked={!!e().allDay} onChange={(x) => set({ allDay: x.currentTarget.checked, start: x.currentTarget.checked ? undefined : e().start ?? "09:00", end: x.currentTarget.checked ? undefined : e().end ?? "10:00" })} /> All day</label>
        </div>
        <Show when={e().allDay}>
          <div class="row" style={{ "margin-bottom": "10px" }}>
            <span class="faint" style={{ "font-size": "12px" }}>Ends</span>
            <Show when={e().endDate || endOpen()} fallback={<button class="btn sm ghost" onClick={() => setEndOpen(true)}>same day — ＋ end date</button>}>
              <input class="input" type="date" style={{ width: "150px" }} value={e().endDate ?? ""} min={e().date} onInput={(x) => set({ endDate: x.currentTarget.value || undefined })} />
              <button class="icon-btn" title="Single day" onClick={() => { set({ endDate: undefined }); setEndOpen(false); }}><G c="✕" /></button>
            </Show>
            <span class="faint" style={{ "font-size": "11.5px" }}>for trips and multi-day events</span>
          </div>
        </Show>
        <div class="field"><span>Repeat</span>
          <div class="row" style={{ "flex-wrap": "wrap" }}>
            <select class="input" style={{ width: "150px" }} value={rep().freq} onChange={(x) => setRep({ ...rep(), raw: undefined, freq: x.currentTarget.value as RepeatState["freq"], days: x.currentTarget.value === "WEEKLY" && !rep().days.length && e().date ? [WEEKDAY_CODES[wd(e().date!)]] : rep().days })}>
              <option value="">Doesn't repeat</option><option value="DAILY">Every day</option><option value="WEEKLY">Every week</option><option value="MONTHLY">Every month</option><option value="YEARLY">Every year</option>
            </select>
            <Show when={rep().freq}>
              <span class="faint" style={{ "font-size": "12px" }}>until</span>
              <Show when={rep().until || untilOpen()} fallback={<button class="btn sm ghost" onClick={() => setUntilOpen(true)}>no end — ＋ set end date</button>}>
                <input class="input" type="date" style={{ width: "150px" }} value={rep().until} min={e().date}
                  ref={(el) => !rep().until && queueMicrotask(() => { el.focus(); try { (el as any).showPicker?.(); } catch {} })}
                  onInput={(x) => setRep({ ...rep(), raw: undefined, until: x.currentTarget.value })}
                  onBlur={() => !rep().until && setUntilOpen(false)} />
                <button class="icon-btn" title="No end date" onClick={() => { setRep({ ...rep(), raw: undefined, until: "" }); setUntilOpen(false); }}><G c="✕" /></button>
              </Show>
            </Show>
          </div>
          <Show when={rep().freq === "WEEKLY"}>
            <div class="days-row" style={{ "margin-top": "6px" }}>
              <For each={WEEKDAY_CODES}>{(c, i) => <button class={rep().days.includes(c) ? "on" : ""} onClick={() => setRep({ ...rep(), raw: undefined, days: rep().days.includes(c) ? rep().days.filter((x) => x !== c) : [...rep().days, c] })}>{DAYS[i()]}</button>}</For>
            </div>
          </Show>
          <Show when={rep().raw}><small class="faint">Repeats with a rule this editor can't show ({rep().raw}). It's kept as is unless you change it.</small></Show>
        </div>
        <div class="row" style={{ "margin-bottom": "12px" }}>
          <label class="field grow" style={{ margin: 0 }}><span>Calendar</span>
            <select value={e().calendar ?? ""} onChange={async (x) => {
              const v = x.currentTarget.value;
              if (v !== "__new") return set({ calendar: v });
              x.currentTarget.value = e().calendar ?? "";
              const name = await newCalendar();
              if (name) { await refetchCfg(); set({ calendar: name }); }
            }}>
              <For each={cfg()?.calendars}>{(c) => <option value={c.name}>{c.name}</option>}</For>
              <option value="__new">＋ New calendar…</option>
            </select>
          </label>
          <label class="field grow" style={{ margin: 0 }}><span>Location</span><input value={e().location ?? ""} placeholder="Optional" onInput={(x) => set({ location: x.currentTarget.value })} /></label>
        </div>
        <div class="field"><span>Color</span>
          <div class="ev-colors">
            <button class="ev-sw cal" classList={{ on: !e().color }} style={{ "--c": color() }} title={`Same as ${e().calendar || "its calendar"}`} onClick={() => set({ color: "" })}><i />{e().calendar || "Calendar"}</button>
            <For each={COLORS}>{(c) => <button class="ev-sw" classList={{ on: e().color === c }} style={{ "--c": c }} title={c} aria-label={`Color ${c}`} onClick={() => set({ color: c })}><i /></button>}</For>
          </div>
        </div>
        <label class="field"><span>Notes</span><textarea class="notes-area" style={{ "min-height": "70px" }} value={e().notes ?? ""} onKeyDown={tabIndent} onInput={(x) => set({ notes: x.currentTarget.value })} placeholder="Markdown. Type [[ in the file to link notes." /></label>
        <div class="foot">
          <Show when={e().path}><button class="btn danger" onClick={remove}>Delete</button><button class="btn ghost" onClick={() => api.reveal(e().path!)}>Show file</button></Show>
          <button class="btn spacer" onClick={p.onClose}>Cancel</button>
          <button class="btn pri" disabled={busy()} onClick={save}>{p.ev ? "Save" : "Add event"}</button>
        </div>
      </Show>
    </Modal>
  );
}

// ---------- calendars & subscriptions ----------
const COLORS = ["#7aa7e8", "#a98ae8", "#e8a25c", "#7cc79a", "#e87a8f", "#5cc8c0", "#e2b93b", "#9b9aa2"];
/** Ask for a name and add a calendar of your own (Uni, Work, Family…). Returns its name, or null. */
export async function newCalendar(): Promise<string | null> {
  const name = (await askText({ title: "New calendar", message: "A category for your events, like Family, Gym or Side project.", ok: "Add calendar", placeholder: "Calendar name" }))?.trim();
  if (!name) return null;
  try {
    const c = await api.calConfig();
    if (c.calendars.some((x) => x.name.toLowerCase() === name.toLowerCase())) { toast(`“${name}” already exists`); return name; }
    await api.calConfigSave({ ...c, calendars: [...c.calendars, { name, color: COLORS[c.calendars.length % COLORS.length] }] });
    bump();
    toast(`Added “${name}”`);
    return name;
  } catch (e) { fail(e); return null; }
}

function CalendarSettings(p: { onClose: () => void }) {
  const [cfg, setCfg] = createSignal<CalConfig | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [nu, setNu] = createSignal({ name: "", url: "" });
  api.calConfig().then(setCfg).catch(fail);
  const persist = async (c: CalConfig) => { try { setCfg(await api.calConfigSave(c)); } catch (e) { fail(e); } };
  const cycle = (c: string) => COLORS[(COLORS.indexOf(c) + 1) % COLORS.length];
  const sync = async (id: string) => {
    setBusy(id);
    try {
      const [r] = await api.calSync(id);
      toast(r?.ok ? `Loaded ${r.events} events` : `Couldn't load it: ${r?.error ?? "unknown error"}`, r?.ok ? "info" : "error");
      setCfg(await api.calConfig());
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const add = async () => {
    const { name, url } = nu();
    if (!/^(https?|webcal):\/\//i.test(url.trim())) return toast("Paste the calendar's address. It starts with https:// or webcal://");
    const c = cfg()!;
    const saved = await api.calConfigSave({ ...c, subscriptions: [...c.subscriptions, { id: "", name: name.trim() || "Subscribed calendar", url: url.trim(), color: COLORS[(c.subscriptions.length + 4) % COLORS.length], enabled: true, lastSync: 0, lastError: "", eventCount: 0 }] }).catch((e) => { fail(e); return null; });
    if (!saved) return;
    setCfg(saved);
    setNu({ name: "", url: "" });
    await sync(saved.subscriptions[saved.subscriptions.length - 1].id);
  };
  const ago = (t: number) => (t ? `${new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "never");
  return (
    <Modal title="Calendars" onClose={p.onClose} width={560}>
      <Show when={cfg()}>
        {(c) => (
          <>
            <GoogleSection onChange={() => api.calConfig().then(setCfg).catch(() => {})} />
            <div class="card-h" style={{ "margin-top": "20px" }}>Your calendars</div>
            <p class="faint" style={{ "font-size": "12px", "margin-bottom": "8px" }}>Events you add in Commonplace. Each event is a Markdown file in your vault's Calendar folder.</p>
            <For each={c().calendars}>
              {(cal, i) => (
                <div class="row" style={{ "margin-bottom": "6px" }}>
                  <button class="cdot big" style={{ background: cal.color }} title="Change color" onClick={() => persist({ ...c(), calendars: c().calendars.map((x, j) => (j === i() ? { ...x, color: cycle(x.color) } : x)) })} />
                  <input class="input grow" value={cal.name} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onChange={async (e) => {
                    const el = e.currentTarget, name = el.value.trim();
                    if (!name || name === cal.name) { el.value = cal.name; return; }
                    try {
                      const before = cal.name;
                      setCfg(await api.calRename(before, name)); bump();
                      // a hidden calendar stays hidden under its new name
                      const p = loadPrefs();
                      if (p.hidden.includes(`local:${before}`)) localStorage.setItem(PREFS_KEY, JSON.stringify({ ...p, hidden: p.hidden.map((h) => (h === `local:${before}` ? `local:${name}` : h)) })); toast(`Renamed to “${name}”. Its events moved with it.`); }
                    catch (err) { el.value = cal.name; fail(err); }
                  }} />
                  <Show when={c().calendars.length > 1}><button class="icon-btn" title="Remove (events keep their files)" onClick={() => persist({ ...c(), calendars: c().calendars.filter((_, j) => j !== i()) })}><G c="✕" /></button></Show>
                </div>
              )}
            </For>
            <button class="btn sm" onClick={() => persist({ ...c(), calendars: [...c().calendars, { name: `Calendar ${c().calendars.length + 1}`, color: COLORS[c().calendars.length % COLORS.length] }] })}><G c="＋" /> Calendar</button>

            <div class="card-h" style={{ "margin-top": "20px" }}>Subscribed (read-only)</div>
            <For each={c().subscriptions} fallback={<p class="faint" style={{ "font-size": "12px" }}>None yet.</p>}>
              {(s, i) => (
                <div class="sub-row">
                  <div class="row">
                    <button class="cdot big" style={{ background: s.color }} title="Change color" onClick={() => persist({ ...c(), subscriptions: c().subscriptions.map((x, j) => (j === i() ? { ...x, color: cycle(x.color) } : x)) })} />
                    <input class="input grow" value={s.name} onChange={(e) => persist({ ...c(), subscriptions: c().subscriptions.map((x, j) => (j === i() ? { ...x, name: e.currentTarget.value } : x)) })} />
                    <label class="check" style={{ margin: 0 }}><input type="checkbox" checked={s.enabled} onChange={(e) => persist({ ...c(), subscriptions: c().subscriptions.map((x, j) => (j === i() ? { ...x, enabled: e.currentTarget.checked } : x)) })} /> On</label>
                    <button class="btn sm" disabled={busy() === s.id} onClick={() => sync(s.id)}>{busy() === s.id ? "…" : "↻"}</button>
                    <button class="icon-btn" title="Remove" onClick={async () => { if (await ask({ title: `Remove “${s.name}”?`, message: "Its events disappear from Commonplace. Nothing changes in the original calendar.", ok: "Remove", danger: true })) persist({ ...c(), subscriptions: c().subscriptions.filter((_, j) => j !== i()) }); }}><G c="✕" /></button>
                  </div>
                  <small class={s.lastError ? "err" : "faint"}>{s.lastError ? `⚠ ${s.lastError}` : `${s.eventCount} events — updated ${ago(s.lastSync)}`}</small>
                </div>
              )}
            </For>
            <div class="sub-add">
              <input class="input" placeholder="Name, e.g. Google — Personal" value={nu().name} onInput={(e) => setNu({ ...nu(), name: e.currentTarget.value })} />
              <input class="input" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" value={nu().url} onInput={(e) => setNu({ ...nu(), url: e.currentTarget.value })} onKeyDown={(e) => e.key === "Enter" && add()} />
              <button class="btn pri" disabled={!!busy()} onClick={add}>Subscribe</button>
            </div>
            <details class="help">
              <summary>How to subscribe to a calendar (read-only)</summary>
              <ol>
                <li>Open Google Calendar on the web and go to <b>Settings</b> (⚙ → Settings).</li>
                <li>Under <b>Settings for my calendars</b>, pick the calendar.</li>
                <li>Scroll to <b>Integrate calendar</b> and copy the <b>Secret address in iCal format</b>.</li>
                <li>Paste it above. Commonplace refreshes it when the calendar opens (at most hourly) or when you press ↻.</li>
              </ol>
              <p>Keep that address private: anyone with it can read the calendar. Commonplace stores it only in your vault's <code>.commonplace/calendars.json</code>. Outlook ("Publish calendar → ICS"), iCloud ("Public calendar") and most university timetables work the same way.</p>
            </details>
          </>
        )}
      </Show>
    </Modal>
  );
}

// ---------- Google Calendar (two-way) ----------
function GoogleSection(p: { onChange: () => void }) {
  const [st, setSt] = createSignal<{ settings: GoogleSettings; connected: boolean } | null>(null);
  const [cals, setCals] = createSignal<GoogleCal[] | null>(null);
  const [cred, setCred] = createSignal({ id: "", secret: "" });
  const [busy, setBusy] = createSignal<"" | "signin" | "sync" | "load">("");
  const load = async () => {
    try {
      const s = await api.googleStatus();
      setSt(s);
      if (s.connected && !cals()) {
        setBusy("load");
        setCals(await api.googleCalendars().catch((e) => { fail(e); return []; }));
        setBusy("");
      }
    } catch (e) { fail(e); }
  };
  load();
  const linked = (id: string) => st()?.settings.calendars.find((c) => c.id === id);
  const signIn = async () => {
    const { id, secret } = cred();
    if (!id.trim() || !secret.trim()) return toast("Paste both the client ID and the client secret");
    if (!id.trim().endsWith(".apps.googleusercontent.com")) return toast("That doesn't look like a Google client ID. It ends in .apps.googleusercontent.com", "error");
    setBusy("signin");
    toast("Finish signing in in your browser…");
    try { await api.googleConnect(id, secret); setCred({ id: "", secret: "" }); setCals(null); await load(); toast("Connected to Google Calendar"); }
    catch (e) { fail(e); } finally { setBusy(""); }
  };
  const persist = async (list: LinkedCal[]) => {
    try { const s = await api.googleLink(list); setSt({ ...st()!, settings: s }); p.onChange(); } catch (e) { fail(e); }
  };
  const toggle = (g: GoogleCal, on: boolean) => {
    const cur = st()!.settings.calendars;
    if (!on) return persist(cur.filter((c) => c.id !== g.id));
    persist([...cur, { id: g.id, name: g.name, local: g.primary ? "Google" : g.name, color: g.color, timeZone: g.timeZone, readOnly: g.readOnly, lastSync: 0, lastError: "", count: 0 }]);
  };
  const rename = (id: string, local: string) => persist(st()!.settings.calendars.map((c) => (c.id === id ? { ...c, local } : c)));
  const syncNow = async () => {
    setBusy("sync");
    try {
      const r = await api.googleSync();
      toast(r.errors.length ? `Google: ${r.errors.join("; ")}` : `Synced with Google — ${r.pulled} in, ${r.pushed} out${r.removed ? `, ${r.removed} removed` : ""}`, r.errors.length ? "error" : "info");
      bump();
      setSt(await api.googleStatus());
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const disconnect = async () => {
    if (!(await ask({ title: "Sign out of Google?", message: "Syncing stops. Events already copied stay in your vault as Commonplace events; nothing changes on Google.", ok: "Sign out" }))) return;
    try { await api.googleDisconnect(); setCals(null); await load(); } catch (e) { fail(e); }
  };
  const ago = (t: number) => (t ? new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "not yet");
  return (
    <Show when={st()}>
      {(s) => (
        <div class="gsync">
          <div class="card-h">Google Calendar — two-way</div>
          <Show when={s().connected} fallback={
            <>
              <p class="faint" style={{ "font-size": "12px", "margin-bottom": "8px" }}>Events sync both ways: edit in Commonplace or in Google, on any device. They're saved as Markdown files in your vault too, so they work offline.</p>
              <div class="sub-add">
                <input class="input" placeholder="Client ID (…apps.googleusercontent.com)" value={cred().id} onInput={(e) => setCred({ ...cred(), id: e.currentTarget.value })} />
                <input class="input" type="password" placeholder="Client secret" value={cred().secret} onInput={(e) => setCred({ ...cred(), secret: e.currentTarget.value })} onKeyDown={(e) => e.key === "Enter" && signIn()} />
                <button class="btn pri" disabled={!!busy()} onClick={signIn}>{busy() === "signin" ? "Waiting for browser…" : "Sign in with Google"}</button>
              </div>
              <details class="help">
                <summary>Get a client ID (once, about 10 minutes)</summary>
                <ol>
                  <li>Open <b>console.cloud.google.com</b> and create a project, e.g. “Commonplace”.</li>
                  <li><b>APIs &amp; Services → Library</b>: find <b>Google Calendar API</b> and press <b>Enable</b>.</li>
                  <li><b>Google Auth Platform → Get started</b>: app name “Commonplace”, your email, audience <b>External</b>.</li>
                  <li><b>Audience</b>: press <b>Publish app</b>. (Left in “Testing”, Google signs Commonplace out every 7 days.)</li>
                  <li><b>Clients → Create client</b>: type <b>Desktop app</b>, name “Commonplace”. Copy the <b>Client ID</b> and <b>Client secret</b> here.</li>
                  <li>Press <b>Sign in with Google</b>. Google warns the app isn't verified (it's your own): <b>Advanced → Go to Commonplace</b>, then allow calendar access.</li>
                </ol>
                <p>The client secret and the sign-in are stored in your Mac's Keychain, not in the vault.</p>
              </details>
            </>
          }>
            <div class="row" style={{ "margin-bottom": "8px" }}>
              <span class="grow" style={{ "font-size": "13px" }}>Signed in as <b>{s().settings.account}</b></span>
              <button class="btn sm" disabled={!!busy() || !s().settings.calendars.length} onClick={syncNow}>{busy() === "sync" ? "Syncing…" : "↻ Sync now"}</button>
              <button class="btn sm ghost" onClick={disconnect}>Sign out</button>
            </div>
            <small class={s().settings.lastError ? "err" : "faint"}>{s().settings.lastError ? `⚠ ${s().settings.lastError}` : `Last sync ${ago(s().settings.lastSync)} — syncs every 10 minutes and right after you change an event`}</small>
            <div style={{ "margin-top": "10px" }}>
              <Show when={cals()} fallback={<p class="faint" style={{ "font-size": "12px" }}>{busy() === "load" ? "Loading your Google calendars…" : ""}</p>}>
                <For each={cals()!}>
                  {(g) => (
                    <div class="row" style={{ "margin-bottom": "6px" }}>
                      <label class="check" style={{ margin: 0, "min-width": "0", flex: "1" }}>
                        <input type="checkbox" checked={!!linked(g.id)} onChange={(e) => toggle(g, e.currentTarget.checked)} />
                        <span class="cdot" style={{ background: g.color }} />
                        <span style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>{g.name}{g.readOnly ? " — read-only" : ""}</span>
                      </label>
                      <Show when={linked(g.id)}>
                        {(l) => (
                          <>
                            <span class="faint" style={{ "font-size": "12px" }}>into</span>
                            <input class="input" style={{ width: "150px" }} value={l().local} title="The Commonplace calendar its events go into" onChange={(e) => rename(g.id, e.currentTarget.value)} />
                          </>
                        )}
                      </Show>
                    </div>
                  )}
                </For>
                <small class="faint">Ticked calendars sync into the Commonplace calendar named on the right. Events you add to that Commonplace calendar go to Google.</small>
              </Show>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
