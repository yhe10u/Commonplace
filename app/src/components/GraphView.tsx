// The whole vault as a map: every page a dot, every [[link]] a line.
// Force layout with grid-based repulsion (fast enough for ~800 pages),
// animated while it settles. Scroll to zoom, drag to pan, click to open.
// On open (and on Replay) the map grows in time order: pages appear oldest
// first, each one fading in beside the page it links to, and a link draws
// itself once both its pages are there.
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show } from "solid-js";
import { dateWithYear } from "../lib/dates";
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
  // growth animation: how many pages (oldest first) are on show right now
  const [shown, setShown] = createSignal(Infinity);
  const [growing, setGrowing] = createSignal(false);
  const born = new Map<string, number>(); // path → when it appeared (ms), for the fade and the link draw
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

  /** Oldest first; pages with no date go last. */
  const order = createMemo(() => [...(graph()?.nodes ?? [])].sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || a.path.localeCompare(b.path)));
  const rank = createMemo(() => new Map(order().map((n, i) => [n.path, i])));
  const visible = (path: string) => (rank().get(path) ?? 0) < shown();
  const edgeShown = (a: string, b: string) => visible(a) && visible(b);
  const age = (path: string) => Math.min(1, (performance.now() - (born.get(path) ?? 0)) / 700);

  const simulate = () => {
    const g = graph();
    if (!g) return;
    const nodes = g.nodes.filter((n) => visible(n.path));
    const L = 90, CELL = 140;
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
            const f = (3200 / d2) * alpha;
            const d = Math.sqrt(d2);
            p.vx += (ddx / d) * f;
            p.vy += (ddy / d) * f;
          }
        }
      }
      for (const [a, b] of g.edges) {
        if (!edgeShown(a, b)) continue;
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
        p.vx -= p.x * 0.002 * alpha; p.vy -= p.y * 0.002 * alpha; // gravity
        p.x += Math.max(-30, Math.min(30, p.vx)); p.y += Math.max(-30, Math.min(30, p.vy));
        p.vx *= 0.7; p.vy *= 0.7;
      }
      alpha = Math.max(alpha * 0.985, 0.01);
    }
    setTick((t) => t + 1);
    if (alpha > 0.03 || growing() || performance.now() - lastBorn < 800) raf = requestAnimationFrame(simulate);
  };
  let lastBorn = 0;

  /** Grow the map in time order. Each page starts beside a page it links to, so it drifts into place instead of flying in. */
  let growTimer = 0;
  const grow = () => {
    const g = graph();
    clearTimeout(growTimer);
    if (!g || !g.nodes.length) { setShown(Infinity); return; }
    const ord = order(), n = ord.length;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { setShown(Infinity); return; }
    born.clear(); pos.clear(); setShown(0); setGrowing(true);
    const total = Math.min(9000, Math.max(2600, n * 45)); // whole story takes 2.6 to 9 seconds
    const t0 = performance.now();
    let k = 0;
    const step = () => {
      const want = Math.min(n, Math.ceil(((performance.now() - t0) / total) * n * 1.0001));
      while (k < want) {
        const node = ord[k++];
        const nb = [...(neighbours().get(node.path) ?? [])].find((q) => (rank().get(q) ?? n) < k - 1);
        const anchor = nb ? pos.get(nb) : undefined;
        const a = Math.random() * Math.PI * 2;
        pos.set(node.path, anchor ? { x: anchor.x + Math.cos(a) * 20, y: anchor.y + Math.sin(a) * 20, vx: 0, vy: 0 }
          : { x: Math.cos(a) * 60 * Math.random(), y: Math.sin(a) * 60 * Math.random(), vx: 0, vy: 0 });
        born.set(node.path, performance.now());
      }
      lastBorn = performance.now();
      setShown(k); alpha = Math.max(alpha, 0.5);
      cancelAnimationFrame(raf); raf = requestAnimationFrame(simulate);
      if (k < n) growTimer = window.setTimeout(step, 40);
      else { setGrowing(false); alpha = 0.6; }
    };
    step();
  };

  let grewFor = "";
  createEffect(on(graph, (g) => {
    if (!g) return;
    const key = include().join(",");
    if (key !== grewFor) { grewFor = key; grow(); return; } // first open, or a different mix of pages: tell the story again
    // same pages, edited: keep what's there, place anything new, settle gently
    const r = Math.sqrt(g.nodes.length) * 40;
    for (const n of g.nodes) {
      if (!pos.has(n.path)) {
        const a = Math.random() * Math.PI * 2, d = Math.random() * r;
        pos.set(n.path, { x: Math.cos(a) * d, y: Math.sin(a) * d, vx: 0, vy: 0 });
      }
    }
    setShown(Infinity); alpha = 0.4;
    cancelAnimationFrame(raf); raf = requestAnimationFrame(simulate);
  }));
  onCleanup(() => { cancelAnimationFrame(raf); clearTimeout(growTimer); });

  const nowDate = () => { const n = order()[Math.min(shown(), order().length) - 1]; return n?.date ?? ""; };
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
        <span class="faint" style={{ "font-size": "12px" }}>{Math.min(shown(), graph()?.nodes.length ?? 0)} of {graph()?.nodes.length ?? 0} pages — {(graph()?.edges ?? []).filter(([a, b]) => edgeShown(a, b)).length} links</span>
        <Show when={growing() && nowDate()}><span class="gdate">{dateWithYear(nowDate())}</span></Show>
        <button class="btn sm spacer" onClick={grow} title="Watch the map grow from your oldest page to your newest">Replay</button>
        <button class="btn sm" onClick={() => setView({ x: 0, y: 0, k: 1 })}>Recenter</button>
      </div>
      <svg ref={svg} class="gcanvas" onWheel={onWheel} onPointerDown={onDown}>
        <g transform={(tick(), `translate(${(svg?.clientWidth ?? 0) / 2 + view().x} ${(svg?.clientHeight ?? 0) / 2 + view().y}) scale(${view().k})`)}>
          <For each={(graph()?.edges ?? []).filter(([a, b]) => edgeShown(a, b))}>
            {([a, b]) => {
              const on = () => { const h = hover(); return h ? h === a || h === b : false; };
              // a link draws itself out of its older page toward the newer one
              const grown = () => (tick(), Math.min(1, (performance.now() - Math.max(born.get(a) ?? 0, born.get(b) ?? 0)) / 900));
              const from = () => ((rank().get(a) ?? 0) <= (rank().get(b) ?? 0) ? a : b);
              const to = () => (from() === a ? b : a);
              const fx = () => (tick(), pos.get(from())?.x ?? 0), fy = () => (tick(), pos.get(from())?.y ?? 0);
              const tx = () => (tick(), pos.get(to())?.x ?? 0), ty = () => (tick(), pos.get(to())?.y ?? 0);
              return (
                <line x1={fx()} y1={fy()} x2={fx() + (tx() - fx()) * (1 - (1 - grown()) ** 3)} y2={fy() + (ty() - fy()) * (1 - (1 - grown()) ** 3)}
                  stroke={on() ? "var(--accent)" : "var(--line2)"} stroke-width={on() ? 1.6 / view().k : 0.8 / view().k} opacity={hover() && !on() ? 0.25 : 0.9} />
              );
            }}
          </For>
          <For each={order().filter((n) => visible(n.path))}>
            {(n) => {
              const grownR = () => (tick(), 1 - (1 - age(n.path)) ** 3); // eases 0 → 1 over 0.7 s
              const r = () => (3.5 + Math.min(Math.sqrt(n.depth) * 2.2, 11)) * (0.3 + 0.7 * grownR());
              const showLabel = () => !growing() && (view().k > 1.5 || topLabels().has(n.path) || hover() === n.path || (!!hover() && lit(n.path)) || !!matches()?.has(n.path));
              return (
                <g class="gnode" style={{ cursor: "pointer", opacity: (lit(n.path) ? 1 : 0.15) * (tick(), age(n.path)) }}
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
      <div class="graph-legend gleg"><For each={GRAPH_LEGEND}>{([k, l]) => <span><i style={{ background: kindColor(k) }} />{l}</span>}</For><span><i style={{ background: kindColor("record") }} />Collection</span><span class="faint">— bigger = more links — scroll to zoom, drag to move</span></div>
      <Show when={graph() && !graph()!.nodes.length}><div class="empty" style={{ position: "absolute", top: "45%", left: 0, right: 0 }}>Nothing to show. Turn on a type above, or link pages with [[…]].</div></Show>
    </div>
  );
}
