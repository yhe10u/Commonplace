// The whole vault as a map: every page a dot, every [[link]] a line.
// Force layout with grid-based repulsion (fast enough for ~800 pages),
// animated while it settles. Scroll to zoom, drag to pan, click to open.
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show } from "solid-js";
import { api } from "../lib/api";
import { dataVersion, openCollection, openJournal, openNote, followLink } from "../lib/store";
import { GRAPH_LEGEND, kindColor } from "./Graph";

type Include = "notes" | "journal" | "habits" | "records";
const KEY = "ltms-graph";
interface P { x: number; y: number; vx: number; vy: number }

export default function GraphView() {
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? ""); } catch { return null; } })();
  const [include, setInclude] = createSignal<Include[]>(saved?.include ?? ["notes", "records"]);
  const [query, setQuery] = createSignal("");
  const [hover, setHover] = createSignal<string | null>(null);
  const [view, setView] = createSignal({ x: 0, y: 0, k: 1 });
  const [tick, setTick] = createSignal(0);
  let svg!: SVGSVGElement;

  createEffect(() => localStorage.setItem(KEY, JSON.stringify({ include: include() })));
  const [graph] = createResource(() => [include().join(","), dataVersion()] as const, ([inc]) => api.graphAll(inc ? inc.split(",") : []));

  // positions survive refetches so the map doesn't jump when something changes
  const pos = new Map<string, P>();
  let raf = 0;
  let alpha = 1;
  const neighbours = createMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const [a, b] of graph()?.edges ?? []) {
      if (!m.has(a)) m.set(a, new Set());
      if (!m.has(b)) m.set(b, new Set());
      m.get(a)!.add(b);
      m.get(b)!.add(a);
    }
    return m;
  });

  const simulate = () => {
    const g = graph();
    if (!g) return;
    const nodes = g.nodes;
    const L = 70, CELL = 110;
    for (let it = 0; it < 3; it++) {
      // repulsion: only between nodes in nearby grid cells
      const grid = new Map<string, P[]>();
      for (const n of nodes) {
        const p = pos.get(n.path)!;
        const k = `${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`;
        (grid.get(k) ?? grid.set(k, []).get(k)!).push(p);
      }
      for (const n of nodes) {
        const p = pos.get(n.path)!;
        const cx = Math.floor(p.x / CELL), cy = Math.floor(p.y / CELL);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          for (const q of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
            if (q === p) continue;
            let ddx = p.x - q.x, ddy = p.y - q.y;
            let d2 = ddx * ddx + ddy * ddy;
            if (d2 < 1) { ddx = Math.random() - 0.5; ddy = Math.random() - 0.5; d2 = 1; }
            if (d2 > CELL * CELL) continue;
            const f = (1800 / d2) * alpha;
            const d = Math.sqrt(d2);
            p.vx += (ddx / d) * f;
            p.vy += (ddy / d) * f;
          }
        }
      }
      for (const [a, b] of g.edges) {
        const p = pos.get(a), q = pos.get(b);
        if (!p || !q) continue;
        const dx = q.x - p.x, dy = q.y - p.y;
        const d = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
        const f = (d - L) * 0.03 * alpha;
        p.vx += (dx / d) * f; p.vy += (dy / d) * f;
        q.vx -= (dx / d) * f; q.vy -= (dy / d) * f;
      }
      for (const n of nodes) {
        const p = pos.get(n.path)!;
        p.vx -= p.x * 0.004 * alpha; p.vy -= p.y * 0.004 * alpha; // gravity
        p.x += Math.max(-30, Math.min(30, p.vx)); p.y += Math.max(-30, Math.min(30, p.vy));
        p.vx *= 0.7; p.vy *= 0.7;
      }
      alpha = Math.max(alpha * 0.985, 0.01);
    }
    setTick((t) => t + 1);
    if (alpha > 0.03) raf = requestAnimationFrame(simulate);
  };

  createEffect(on(graph, (g) => {
    if (!g) return;
    const r = Math.sqrt(g.nodes.length) * 30;
    for (const n of g.nodes) {
      if (!pos.has(n.path)) {
        const a = Math.random() * Math.PI * 2, d = Math.random() * r;
        pos.set(n.path, { x: Math.cos(a) * d, y: Math.sin(a) * d, vx: 0, vy: 0 });
      }
    }
    alpha = pos.size > g.nodes.length * 0.8 && tick() > 0 ? 0.4 : 1;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(simulate);
  }));
  onCleanup(() => cancelAnimationFrame(raf));

  const matches = createMemo(() => {
    const q = query().trim().toLowerCase();
    return q.length < 2 ? null : new Set((graph()?.nodes ?? []).filter((n) => n.title.toLowerCase().includes(q)).map((n) => n.path));
  });
  const topLabels = createMemo(() => new Set([...(graph()?.nodes ?? [])].sort((a, b) => b.depth - a.depth).slice(0, 18).map((n) => n.path)));
  const lit = (path: string) => {
    const h = hover();
    if (h) return h === path || !!neighbours().get(h)?.has(path);
    const m = matches();
    return m ? m.has(path) : true;
  };
  const open = (n: { path: string; module: string; title: string }) => {
    if (n.module === "note") openNote(n.path);
    else if (n.module === "journal") openJournal(n.path.split("/").pop()!.replace(".md", ""));
    else if (n.module.startsWith("record:")) openCollection(n.module.slice(7), n.path);
    else followLink(n.title);
  };

  // zoom around the pointer; drag empty space to pan
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const v = view();
    const k = Math.max(0.15, Math.min(4, v.k * Math.exp(-e.deltaY * 0.0015)));
    const mx = e.clientX - r.left - r.width / 2, my = e.clientY - r.top - r.height / 2;
    setView({ k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k });
  };
  const onDown = (e: PointerEvent) => {
    if ((e.target as Element).closest(".gnode")) return;
    const s = { x: e.clientX, y: e.clientY, v: view() };
    const move = (m: PointerEvent) => setView({ ...s.v, x: s.v.x + m.clientX - s.x, y: s.v.y + m.clientY - s.y });
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const focusFirst = () => {
    const first = [...(matches() ?? [])][0];
    const p = first && pos.get(first);
    if (p) setView({ k: 1.6, x: -p.x * 1.6, y: -p.y * 1.6 });
  };
  const toggle = (i: Include) => setInclude(include().includes(i) ? include().filter((x) => x !== i) : [...include(), i]);

  return (
    <div class="gview">
      <div class="gbar">
        <For each={[["notes", "Notes"], ["records", "Collections"], ["journal", "Journal"], ["habits", "Habits"]] as [Include, string][]}>
          {([k, l]) => <button class={`src ${include().includes(k) ? "" : "off"}`} onClick={() => toggle(k)}>{l}</button>}
        </For>
        <input class="input" style={{ width: "220px" }} placeholder="⌕ Find a page…" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && focusFirst()} />
        <span class="faint" style={{ "font-size": "12px" }}>{graph()?.nodes.length ?? 0} pages · {graph()?.edges.length ?? 0} links</span>
        <button class="btn sm spacer" onClick={() => setView({ x: 0, y: 0, k: 1 })}>Recenter</button>
      </div>
      <svg ref={svg} class="gcanvas" onWheel={onWheel} onPointerDown={onDown}>
        <g transform={(tick(), `translate(${(svg?.clientWidth ?? 0) / 2 + view().x} ${(svg?.clientHeight ?? 0) / 2 + view().y}) scale(${view().k})`)}>
          <For each={graph()?.edges ?? []}>
            {([a, b]) => {
              const on = () => { const h = hover(); return h ? h === a || h === b : false; };
              return (
                <line x1={(tick(), pos.get(a)?.x ?? 0)} y1={(tick(), pos.get(a)?.y ?? 0)} x2={(tick(), pos.get(b)?.x ?? 0)} y2={(tick(), pos.get(b)?.y ?? 0)}
                  stroke={on() ? "var(--accent)" : "var(--line2)"} stroke-width={on() ? 1.6 / view().k : 0.8 / view().k} opacity={hover() && !on() ? 0.25 : 0.9} />
              );
            }}
          </For>
          <For each={graph()?.nodes ?? []}>
            {(n) => {
              const r = () => 3.5 + Math.min(Math.sqrt(n.depth) * 2.2, 11);
              const showLabel = () => view().k > 1.5 || topLabels().has(n.path) || hover() === n.path || (!!hover() && lit(n.path)) || !!matches()?.has(n.path);
              return (
                <g class="gnode" style={{ cursor: "pointer", opacity: lit(n.path) ? 1 : 0.15 }}
                  onMouseEnter={() => setHover(n.path)} onMouseLeave={() => setHover(null)} onClick={() => open(n)}>
                  <circle cx={(tick(), pos.get(n.path)?.x ?? 0)} cy={(tick(), pos.get(n.path)?.y ?? 0)} r={r()} fill={kindColor(n.kind)}
                    stroke={matches()?.has(n.path) ? "var(--text)" : "var(--card)"} stroke-width={1.5 / view().k} />
                  <Show when={showLabel()}>
                    <text x={(tick(), pos.get(n.path)?.x ?? 0)} y={(tick(), (pos.get(n.path)?.y ?? 0) + r() + 11 / view().k)} text-anchor="middle"
                      font-size={String(11 / view().k)} fill="var(--muted)" style={{ "pointer-events": "none" }}>
                      {n.title.length > 28 ? n.title.slice(0, 27) + "…" : n.title}
                    </text>
                  </Show>
                </g>
              );
            }}
          </For>
        </g>
      </svg>
      <div class="graph-legend gleg"><For each={GRAPH_LEGEND}>{([k, l]) => <span><i style={{ background: kindColor(k) }} />{l}</span>}</For><span><i style={{ background: kindColor("record") }} />Collection</span><span class="faint">· bigger = more links · scroll to zoom, drag to move</span></div>
      <Show when={graph() && !graph()!.nodes.length}><div class="empty" style={{ position: "absolute", top: "45%", left: 0, right: 0 }}>Nothing to show. Turn on a type above, or link pages with [[…]].</div></Show>
    </div>
  );
}
