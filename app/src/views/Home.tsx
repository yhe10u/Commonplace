// Home: a 12-column grid of widgets. In edit mode, drag to move, drag the corner
// to resize, and add or remove widgets. The layout is saved to .commonplace/layouts/home.json.
import { type Component, createEffect, createResource, createSignal, For, on, onCleanup, Show, untrack } from "solid-js";
import { Counts } from "../components/Counts";
import { Dynamic } from "solid-js/web";
import { api, type Layout, type Widget } from "../lib/api";
import { externalChange, fail, toast } from "../lib/store";
import { Modal } from "../components/ui";
import {
  CalendarWidget, ChartWidget, TodoWidget, Greeting, HabitsToday, HeatmapWidget, InboxWidget, UpcomingWidget, METRICS, NoteWidget, RandomNoteWidget, RecentJournal, Scorecard, type WidgetProps,
} from "../widgets/basic";
import { Launchpad } from "../widgets/Launchpad";
import { CollectionChart, CollectionList, CollectionSettings, CollectionStat, CollectionTimeline } from "../widgets/collections";
import { CustomSettings, CustomWidget } from "../widgets/Custom";
import { ask } from "../components/Dialog";
import { G, Ico } from "../components/Icon";
import { HOME_TEMPLATES, instantiate, type HomeTemplate } from "../lib/homeTemplates";

interface Kind {
  name: string; icon: string; desc: string; component: Component<WidgetProps>;
  w: number; h: number; minW: number; minH: number; cls?: string; config?: Record<string, any>; settings?: ("title" | "metric" | "days" | "collection" | "custom")[];
}
const KINDS: Record<string, Kind> = {
  greeting: { name: "Journal prompt", icon: "✎", desc: "Greeting, quick entry and mood", component: Greeting, w: 6, h: 2, minW: 4, minH: 2, cls: "greet" },
  scorecard: { name: "Scorecard", icon: "#", desc: "Streaks, averages, completion", component: Scorecard, w: 3, h: 1, minW: 2, minH: 1, cls: "sc", config: { metric: "journal_streak" }, settings: ["metric"] },
  launchpad: { name: "Launchpad", icon: "⌘", desc: "Links, apps and nested folders", component: Launchpad, w: 5, h: 3, minW: 2, minH: 2, config: { title: "Links", tiles: [] }, settings: ["title"] },
  habits_today: { name: "Today's habits", icon: "◉", desc: "Check off habits from Home", component: HabitsToday, w: 4, h: 3, minW: 3, minH: 2 },
  todo: { name: "To-do", icon: "✓", desc: "Tasks for today, overdue and undated (same list as Calendar)", component: TodoWidget, w: 4, h: 3, minW: 3, minH: 2, settings: ["title"] },
  calendar: { name: "Mini calendar", icon: "▦", desc: "Month view; click a day to open it", component: CalendarWidget, w: 3, h: 3, minW: 3, minH: 3 },
  upcoming: { name: "Upcoming", icon: "⏱", desc: "Events in the next days, from every calendar", component: UpcomingWidget, w: 4, h: 3, minW: 3, minH: 2, config: { days: 7 }, settings: ["title", "days"] },
  chart: { name: "Mood chart", icon: "📈", desc: "Mood, energy and habits over time", component: ChartWidget, w: 7, h: 3, minW: 4, minH: 2, config: { days: 30 }, settings: ["title", "days"] },
  heatmap: { name: "Habit heatmap", icon: "▩", desc: "A year of habit consistency", component: HeatmapWidget, w: 5, h: 3, minW: 3, minH: 2, settings: ["title"] },
  journal_recent: { name: "Recent entries", icon: "☰", desc: "Your latest journal days", component: RecentJournal, w: 5, h: 3, minW: 3, minH: 2, settings: ["title"] },
  notes_inbox: { name: "Notes inbox", icon: "📥", desc: "Fleeting notes waiting to be processed", component: InboxWidget, w: 4, h: 3, minW: 3, minH: 2, settings: ["title"] },
  random_note: { name: "Rediscover", icon: "✦", desc: "A random note, to resurface old ideas", component: RandomNoteWidget, w: 4, h: 2, minW: 3, minH: 2, settings: ["title"] },
  collection_stat: { name: "Collection scorecard", icon: "Σ", desc: "Count, sum or average from any collection", component: CollectionStat, w: 3, h: 1, minW: 2, minH: 1, cls: "sc", config: { agg: "count" }, settings: ["collection", "title"] },
  collection_chart: { name: "Collection chart", icon: "📊", desc: "Bars or a donut, or follow a collection's Chart view", component: CollectionChart, w: 4, h: 3, minW: 3, minH: 2, settings: ["collection", "title"] },
  collection_timeline: { name: "Collection timeline", icon: "▭", desc: "Projects or trips as bars from start to end", component: CollectionTimeline, w: 8, h: 3, minW: 4, minH: 2, settings: ["collection", "title"] },
  collection_list: { name: "Collection list", icon: "▤", desc: "e.g. books you're reading, with covers", component: CollectionList, w: 4, h: 3, minW: 3, minH: 2, config: { limit: 8 }, settings: ["collection", "title"] },
  custom: { name: "Custom widget", icon: "⟨⟩", desc: "Your own HTML/JS mini-app (or ask Claude)", component: CustomWidget, w: 4, h: 3, minW: 2, minH: 1, config: { title: "", code: "", grants: [] }, settings: ["title", "custom"] },
  note: { name: "Sticky note", icon: "¶", desc: "A sticky note on your canvas", component: NoteWidget, w: 4, h: 2, minW: 2, minH: 1, config: { title: "Note", text: "" }, settings: ["title"] },
};

/** How the widget list is grouped in edit mode. */
const WIDGET_GROUPS: { name: string; types: string[] }[] = [
  { name: "Today", types: ["greeting", "habits_today", "todo", "upcoming", "calendar"] },
  { name: "Stats & charts", types: ["scorecard", "chart", "heatmap"] },
  { name: "Journal & notes", types: ["journal_recent", "notes_inbox", "random_note"] },
  { name: "Collections", types: ["collection_list", "collection_stat", "collection_chart", "collection_timeline"] },
  { name: "Your own", types: ["launchpad", "note", "custom"] },
];
/** Widgets that make sense more than once (each copy can show something different). */
const MULTI = new Set(["scorecard", "chart", "random_note", "collection_list", "collection_stat", "collection_chart", "collection_timeline", "launchpad", "note", "custom", "upcoming"]);

const COLS = 12, ROW = 84, GAP = 14;

// ---------- layout engine ----------
const overlaps = (a: Widget, b: Widget) => a.id !== b.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Push items down out of the way of `moved`, then float everything up. */
export function resolve(items: Widget[], movedId?: string): Widget[] {
  const moved = items.find((i) => i.id === movedId);
  const placed: Widget[] = moved ? [moved] : [];
  const rest = items.filter((i) => i.id !== movedId).sort((a, b) => a.y - b.y || a.x - b.x);
  for (const it of rest) {
    let cur = { ...it };
    let hit: Widget | undefined;
    while ((hit = placed.find((p) => overlaps(cur, p)))) cur = { ...cur, y: hit.y + hit.h };
    placed.push(cur);
  }
  // compact upwards
  const out: Widget[] = [];
  for (const it of [...placed].sort((a, b) => a.y - b.y || a.x - b.x)) {
    let cur = { ...it };
    while (cur.y > 0 && !out.some((o) => overlaps({ ...cur, y: cur.y - 1 }, o))) cur = { ...cur, y: cur.y - 1 };
    out.push(cur);
  }
  return out;
}

export default function Home() {
  const [layout, setLayout] = createSignal<Layout | null>(null);
  const [editing, setEditing] = createSignal(false);
  const [dragId, setDragId] = createSignal<string | null>(null);
  const [configuring, setConfiguring] = createSignal<Widget | null>(null);
  let grid!: HTMLDivElement;

  // Every widget id this screen has held. Widgets in the file that aren't in
  // here were added elsewhere (e.g. by Claude) and must survive our saves.
  const seen = new Set<string>();
  const load = (l: Layout) => { l.widgets.forEach((w) => seen.add(w.id)); setLayout(l); };
  createResource(async () => {
    try { load(await api.layoutGet()); } catch (e) { fail(e); }
  });
  createEffect(on(externalChange, async (c) => {
    if (!c.paths.includes(".commonplace/layouts/home.json") || editing()) return;
    try { load(await api.layoutGet()); } catch {}
  }, { defer: true }));

  let saveTimer: number | undefined;
  const commit = (widgets: Widget[], immediate = false) => {
    widgets.forEach((w) => seen.add(w.id));
    const next = { ...layout()!, widgets };
    setLayout(next);
    clearTimeout(saveTimer);
    const run = async () => {
      // merge: keep widgets added to the file since we loaded it
      let out = next;
      try {
        const disk = await api.layoutGet();
        const extra = disk.widgets.filter((w) => !seen.has(w.id));
        if (extra.length) {
          extra.forEach((w) => seen.add(w.id));
          out = { ...next, widgets: resolve([...next.widgets, ...extra]) };
          setLayout(out);
        }
      } catch {}
      api.layoutSave(out).catch(fail);
    };
    if (immediate) run(); else saveTimer = window.setTimeout(run, 400);
  };
  onCleanup(() => clearTimeout(saveTimer));

  const updateConfig = (id: string, config: Record<string, any>) =>
    commit(layout()!.widgets.map((w) => (w.id === id ? { ...w, config } : w)), true);

  // ---------- smooth moves, resizes and arrivals (FLIP) ----------
  // Grid placement can't be animated by CSS, so after each layout change we
  // animate every widget from where it was (or visibly is, if mid-flight) to where it now is.
  const prevPos = new Map<string, { x: number; y: number; w: number; h: number }>();
  createEffect(() => {
    const l = layout();
    if (!l || !grid) return;
    const ws = l.widgets.map((w) => ({ id: w.id, x: w.x, y: w.y, w: w.w, h: w.h }));
    const skip = untrack(dragId);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const g = grid.getBoundingClientRect();
    const cw = (g.width - GAP * (COLS - 1)) / COLS + GAP, rh = ROW + GAP;
    const box = (w: { x: number; y: number; w: number; h: number }) => ({ l: w.x * cw, t: w.y * rh, w: w.w * cw - GAP, h: w.h * rh - GAP });
    const ease = "cubic-bezier(.2,.8,.2,1)";
    let n = 0;
    for (const w of ws) {
      const el = document.getElementById(w.id);
      const p = prevPos.get(w.id);
      if (!el || reduce) continue;
      if (!p) {
        el.animate(
          [{ opacity: 0, transform: "translateY(10px) scale(.97)" }, { opacity: 1, transform: "none" }],
          { duration: 420, delay: Math.min(n++, 14) * 32, easing: ease, fill: "backwards" },
        );
        continue;
      }
      if (w.id === skip || (p.x === w.x && p.y === w.y && p.w === w.w && p.h === w.h)) continue;
      const b = box(w);
      let a = box(p);
      if (el.getAnimations().length) {
        const r = el.getBoundingClientRect();
        a = { l: r.left - g.left, t: r.top - g.top, w: r.width, h: r.height };
      }
      el.getAnimations().forEach((x) => x.cancel());
      el.animate(
        [
          { transform: `translate(${a.l - b.l}px, ${a.t - b.t}px)`, width: `${a.w}px`, height: `${a.h}px` },
          { transform: "translate(0, 0)", width: `${b.w}px`, height: `${b.h}px` },
        ],
        { duration: skip ? 240 : 420, easing: ease },
      );
    }
    prevPos.clear();
    ws.forEach((w) => prevPos.set(w.id, w));
  });

  // ---------- drag & resize ----------
  const cell = () => {
    const width = grid.getBoundingClientRect().width;
    return { cw: (width - GAP * (COLS - 1)) / COLS + GAP, rh: ROW + GAP };
  };
  const startPointer = (e: PointerEvent, w: Widget, mode: "move" | "resize") => {
    if (!editing() || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const { cw, rh } = cell();
    const start = { x: e.clientX, y: e.clientY, w: { ...w } };
    const kind = KINDS[w.type];
    setDragId(w.id);
    const onMove = (ev: PointerEvent) => {
      const dx = Math.round((ev.clientX - start.x) / cw);
      const dy = Math.round((ev.clientY - start.y) / rh);
      const cur = layout()!.widgets.find((x) => x.id === w.id)!;
      let next: Widget;
      if (mode === "move") {
        next = { ...cur, x: Math.max(0, Math.min(COLS - cur.w, start.w.x + dx)), y: Math.max(0, start.w.y + dy) };
      } else {
        next = { ...cur, w: Math.max(kind?.minW ?? 1, Math.min(COLS - cur.x, start.w.w + dx)), h: Math.max(kind?.minH ?? 1, start.w.h + dy) };
      }
      if (next.x === cur.x && next.y === cur.y && next.w === cur.w && next.h === cur.h) return;
      setLayout({ ...layout()!, widgets: resolve(layout()!.widgets.map((x) => (x.id === w.id ? next : x)), w.id) });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragId(null);
      commit(layout()!.widgets, true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const add = (type: string) => {
    const k = KINDS[type];
    const bottom = Math.max(0, ...layout()!.widgets.map((w) => w.y + w.h));
    const w: Widget = { id: `w-${Date.now().toString(36)}`, type, x: 0, y: bottom, w: k.w, h: k.h, config: structuredClone(k.config ?? {}) };
    commit(resolve([...layout()!.widgets, w]), true);
    toast(`Added ${k.name}`);
    setTimeout(() => document.getElementById(w.id)?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
  };
  /** Tick to add a widget; untick removes every copy of it (asking first when there are several). */
  const toggleKind = async (type: string) => {
    const here = layout()!.widgets.filter((w) => w.type === type);
    if (!here.length) return add(type);
    if (here.length > 1 && !(await ask({ title: `Remove ${here.length} ${KINDS[type].name} widgets?`, message: "Every copy on Home goes, with its settings. To remove just one, use its ✕ on Home.", ok: "Remove all", danger: true }))) return;
    commit(resolve(layout()!.widgets.filter((w) => w.type !== type)), true);
  };
  /** Scroll to a widget of this type and flash it, cycling through copies. */
  let locIdx = 0;
  const locate = (type: string) => {
    const here = layout()!.widgets.filter((w) => w.type === type).sort((a, b) => a.y - b.y || a.x - b.x);
    const el = here.length ? document.getElementById(here[locIdx++ % here.length].id) : null;
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
  };
  const remove = (id: string) => commit(resolve(layout()!.widgets.filter((w) => w.id !== id)), true);
  const [picking, setPicking] = createSignal(false);
  /** Replace Home with a template; Launchpad tiles you already set up carry over. */
  const applyTemplate = async (t: HomeTemplate) => {
    if (!(await ask({ title: `Use “${t.name}”?`, message: "Your current widgets will be replaced by this layout. Launchpad links carry over, and you can rearrange everything afterwards.", ok: "Use template" }))) return;
    try {
      const tiles = layout()!.widgets.find((w) => w.type === "launchpad")?.config.tiles;
      const widgets = resolve(instantiate(t, await api.modules(), tiles));
      widgets.forEach((w) => seen.add(w.id));
      // drop every widget we knew of, so the merge in commit() doesn't bring them back
      const next = { ...layout()!, widgets };
      setLayout(next);
      await api.layoutSave(next);
      setPicking(false);
      toast(`Home now uses ${t.name}`);
    } catch (e) { fail(e); }
  };

  return (
    <section class="view" style={{ "padding-right": editing() ? "300px" : undefined }}>
      <div class="top">
        <div><h1>Home</h1><Counts items={[[layout()?.widgets.length ?? 0, "widget|widgets"]]} /></div>
        <div class="acts">
          <button class="btn" onClick={() => setPicking(true)}><G c="▦" /> Templates</button>
          <button class={`btn ${editing() ? "on" : ""}`} onClick={() => setEditing(!editing())}>{editing() ? "✓ Done" : "✎ Edit layout"}</button>
        </div>
      </div>

      <Show when={layout()}>
        <div ref={grid} class="grid" classList={{ editing: editing() }}>
          <For each={layout()!.widgets.map((x) => x.id)}>
            {(id) => {
              // keyed by id so widgets keep their state while the layout changes
              const live = () => layout()!.widgets.find((x) => x.id === id)!;
              const k = () => KINDS[live()?.type];
              return (
                <Show when={live() && k()}>
                  <div
                    id={id}
                    class={`w ${k().cls ?? ""}`}
                    classList={{ dragging: dragId() === id }}
                    style={{ "grid-column": `${live().x + 1} / span ${live().w}`, "grid-row": `${live().y + 1} / span ${live().h}` }}
                    onPointerDown={(e) => startPointer(e, live(), "move")}
                  >
                    <div class="w-tools" onPointerDown={(e) => e.stopPropagation()}>
                      <Show when={k().settings}><button class="icon-btn" title="Settings" onClick={() => setConfiguring(live())}><G c="⚙" /></button></Show>
                      <button class="icon-btn" title="Remove" onClick={() => remove(id)}><G c="✕" /></button>
                    </div>
                    <Dynamic component={k().component} widget={live()} editing={editing()} update={(c: Record<string, any>) => updateConfig(id, c)} />
                    <div class="rs" onPointerDown={(e) => startPointer(e, live(), "resize")} />
                  </div>
                </Show>
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={editing()}>
        <div class="add-panel">
          <h4>Widgets</h4>
          <p>Ticked widgets are on Home. Tick one to add it at the bottom, untick to remove it. Use ＋ to add another copy.</p>
          <For each={WIDGET_GROUPS}>
            {(g) => (
              <>
                <div class="wl-cat">{g.name}</div>
                <For each={g.types}>
                  {(type) => {
                    const k = KINDS[type];
                    const count = () => layout()?.widgets.filter((w) => w.type === type).length ?? 0;
                    return (
                      <div class="wl-row" classList={{ on: count() > 0 }} title={k.desc}>
                        <label>
                          <input type="checkbox" checked={count() > 0} onChange={(e) => { e.currentTarget.checked = count() > 0; toggleKind(type); }} />
                          <span class="wl-ic"><G c={k.icon} /></span>
                          <span class="wl-txt">{k.name}<small>{k.desc}</small></span>
                        </label>
                        <Show when={count() > 1}><span class="wl-n" title={`${count()} on Home`}>×{count()}</span></Show>
                        <Show when={count() > 0}>
                          <button class="icon-btn wl-act" title="Show it on Home" onClick={() => locate(type)}><G c="◎" /></button>
                        </Show>
                        <Show when={count() > 0 && MULTI.has(type)}>
                          <button class="icon-btn wl-act" title="Add another" onClick={() => add(type)}><G c="＋" /></button>
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </>
            )}
          </For>
          <p style={{ "margin-top": "10px" }}>Custom widgets run your own HTML/JS in a sandbox; ask Claude to write one.</p>
        </div>
      </Show>

      <Show when={picking()}>
        <HomeTemplates onClose={() => setPicking(false)} onPick={applyTemplate} />
      </Show>

      <Show when={configuring()}>
        {(w) => <WidgetSettings widget={w()} kind={KINDS[w().type]} onClose={() => setConfiguring(null)} onSave={(c) => { updateConfig(w().id, c); setConfiguring(null); }} />}
      </Show>
    </section>
  );
}

function WidgetSettings(p: { widget: Widget; kind: Kind; onClose: () => void; onSave: (c: Record<string, any>) => void }) {
  const [cfg, setCfg] = createSignal<Record<string, any>>({ ...p.widget.config });
  const set = (k: string, v: any) => setCfg({ ...cfg(), [k]: v });
  const has = (s: "title" | "metric" | "days" | "collection" | "custom") => p.kind.settings?.includes(s);
  return (
    <Modal title={<><G c={p.kind.icon} /> {p.kind.name}</>} onClose={p.onClose} width={p.widget.type === "custom" ? 680 : undefined}>
      <Show when={has("custom")}>
        <CustomSettings config={cfg()} set={set} />
      </Show>
      <Show when={has("collection")}>
        <CollectionSettings type={p.widget.type} config={cfg()} set={set} />
      </Show>
      <Show when={has("title")}>
        <label class="field"><span>Title</span><input value={cfg().title ?? ""} placeholder={p.kind.name} onInput={(e) => set("title", e.currentTarget.value)} /></label>
      </Show>
      <Show when={has("metric")}>
        <label class="field"><span>Shows</span>
          <select value={cfg().metric} onChange={(e) => set("metric", e.currentTarget.value)}>
            <For each={Object.entries(METRICS)}>{([k, label]) => <option value={k}>{label}</option>}</For>
          </select>
        </label>
      </Show>
      <Show when={has("days")}>
        <label class="field"><span>Time range</span>
          <select value={String(cfg().days ?? 30)} onChange={(e) => set("days", Number(e.currentTarget.value))}>
            <Show when={p.widget.type === "upcoming"} fallback={<><option value="14">Last 14 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="180">Last 6 months</option></>}>
              <option value="3">Next 3 days</option><option value="7">Next 7 days</option><option value="14">Next 14 days</option><option value="30">Next 30 days</option>
            </Show>
          </select>
        </label>
      </Show>
      <div class="foot"><button class="btn" onClick={p.onClose}>Cancel</button><button class="btn pri spacer" onClick={() => p.onSave(cfg())}>Save</button></div>
    </Modal>
  );
}

/** List of starting layouts with a scale preview of the one selected. */
function HomeTemplates(p: { onClose: () => void; onPick: (t: HomeTemplate) => void }) {
  const [cur, setCur] = createSignal(HOME_TEMPLATES[0]);
  const [mods] = createResource(() => api.modules().catch(() => []));
  const preview = () => resolve(instantiate(cur(), mods() ?? []));
  const rows = () => Math.max(1, ...preview().map((w) => w.y + w.h));
  const label = (w: Widget) => {
    const m = w.config.module ? mods()?.find((x) => x.id === w.config.module) : undefined;
    const k = KINDS[w.type];
    return { icon: m?.icon ?? k?.icon ?? "", name: w.config.title || (m ? `${m.name}${w.type === "collection_stat" ? " count" : w.type === "collection_chart" ? " by status" : ""}` : w.type === "scorecard" ? METRICS[w.config.metric] : k?.name ?? w.type) };
  };
  const keys = (e: KeyboardEvent) => {
    const i = HOME_TEMPLATES.indexOf(cur());
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setCur(HOME_TEMPLATES[(i + (e.key === "ArrowDown" ? 1 : -1) + HOME_TEMPLATES.length) % HOME_TEMPLATES.length]); }
    else if (e.key === "Enter") { e.preventDefault(); p.onPick(cur()); }
  };
  return (
    <Modal title="Start Home from a template" onClose={p.onClose} width={880}>
      <div class="tpick" tabindex="-1" onKeyDown={keys} ref={(el) => queueMicrotask(() => el.focus())}>
        <div class="tpick-list">
          <For each={HOME_TEMPLATES}>
            {(t) => <button class={`tpick-row ${cur() === t ? "on" : ""}`} onClick={() => setCur(t)} onDblClick={() => p.onPick(t)}><span class="tpick-ic"><Ico v={t.icon} /></span>{t.name}</button>}
          </For>
        </div>
        <div class="tpick-prev">
          <div class="tpv-h"><span class="tpv-ic"><Ico v={cur().icon} /></span><div><b>{cur().name}</b><small>{cur().desc}</small></div></div>
          <div class="hpv" style={{ "grid-template-rows": `repeat(${rows()}, 34px)` }}>
            <For each={preview()}>
              {(w) => <div class="hpv-w" style={{ "grid-column": `${w.x + 1} / span ${w.w}`, "grid-row": `${w.y + 1} / span ${w.h}` }}><span><Ico v={label(w).icon} /></span> {label(w).name}</div>}
            </For>
          </div>
          <Show when={cur().widgets.some((w) => String(w.config.module ?? "").startsWith("$")) && preview().length < cur().widgets.length}>
            <p class="tpv-note muted">Some collection widgets are left out because this vault has no matching collection yet. Add them later from Edit layout.</p>
          </Show>
          <div class="foot" style={{ "margin-top": "14px" }}><button class="btn" onClick={p.onClose}>Cancel</button><button class="btn pri spacer" onClick={() => p.onPick(cur())}>Use {cur().name}</button></div>
        </div>
      </div>
    </Modal>
  );
}
