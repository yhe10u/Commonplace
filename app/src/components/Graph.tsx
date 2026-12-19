// Local graph: the current note and everything within two links of it.
// A tiny force simulation (no library) settles once, then renders as SVG.
import { createMemo, createSignal, For, Show } from "solid-js";
import type { Graph } from "../lib/api";

const COLOR: Record<string, string> = {
  permanent: "var(--data, var(--accent))", literature: "var(--blue)", fleeting: "var(--faint)", moc: "var(--violet)",
  journal: "var(--teal)", habit: "var(--green)", record: "var(--rose)", login: "var(--amber, var(--muted))",
};
export const GRAPH_LEGEND: [string, string][] = [
  ["permanent", "Permanent"], ["literature", "Literature"], ["moc", "Map"], ["fleeting", "Fleeting"], ["journal", "Journal"], ["habit", "Habit"],
];
export const kindColor = (k: string) => COLOR[k] ?? "var(--muted)";

interface P { x: number; y: number; vx: number; vy: number }

export default function LocalGraph(p: { graph: Graph; center: string; height?: number; onOpen: (path: string, module: string) => void }) {
  const W = 300, H = () => p.height ?? 240;
  const [hover, setHover] = createSignal<string | null>(null);

  const layout = createMemo(() => {
    const nodes = p.graph.nodes;
    const idx = new Map(nodes.map((n, i) => [n.path, i]));
    // seed on a circle per depth so the result is stable between renders
    const pos: P[] = nodes.map((n, i) => {
      const r = n.depth * 70;
      const a = (i / Math.max(nodes.length, 1)) * Math.PI * 2;
      return { x: n.path === p.center ? 0 : Math.cos(a) * r, y: n.path === p.center ? 0 : Math.sin(a) * r, vx: 0, vy: 0 };
    });
    const edges = p.graph.edges.map(([a, b]) => [idx.get(a)!, idx.get(b)!] as const).filter(([a, b]) => a != null && b != null);
    for (let step = 0; step < 220; step++) {
      const alpha = 1 - step / 220;
      for (let i = 0; i < pos.length; i++) {
        for (let j = i + 1; j < pos.length; j++) {
          const dx = pos[j].x - pos[i].x, dy = pos[j].y - pos[i].y;
          const d2 = Math.max(dx * dx + dy * dy, 25);
          const f = (900 / d2) * alpha;
          const d = Math.sqrt(d2);
          pos[i].vx -= (dx / d) * f; pos[i].vy -= (dy / d) * f;
          pos[j].vx += (dx / d) * f; pos[j].vy += (dy / d) * f;
        }
      }
      for (const [a, b] of edges) {
        const dx = pos[b].x - pos[a].x, dy = pos[b].y - pos[a].y;
        const d = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
        const f = (d - 60) * 0.02 * alpha;
        pos[a].vx += (dx / d) * f; pos[a].vy += (dy / d) * f;
        pos[b].vx -= (dx / d) * f; pos[b].vy -= (dy / d) * f;
      }
      pos.forEach((q, i) => {
        q.vx -= q.x * 0.01 * alpha; q.vy -= q.y * 0.01 * alpha; // gentle pull to the middle
        if (nodes[i].path === p.center) { q.x = 0; q.y = 0; q.vx = 0; q.vy = 0; return; }
        q.x += q.vx; q.y += q.vy; q.vx *= 0.6; q.vy *= 0.6;
      });
    }
    // fit into the viewport
    const xs = pos.map((q) => q.x), ys = pos.map((q) => q.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs, -1), Math.max(...xs, 1), Math.min(...ys, -1), Math.max(...ys, 1)];
    const s = Math.min((W - 60) / (maxX - minX), (H() - 40) / (maxY - minY), 1.6);
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const pt = (i: number) => ({ x: W / 2 + (pos[i].x - cx) * s, y: H() / 2 + (pos[i].y - cy) * s });
    return { pts: nodes.map((_, i) => pt(i)), edges };
  });

  const linked = (path: string) =>
    hover() === path || p.graph.edges.some(([a, b]) => (a === hover() && b === path) || (b === hover() && a === path));

  return (
    <svg viewBox={`0 0 ${W} ${H()}`} style={{ width: "100%", height: `${H()}px`, display: "block" }}>
      <For each={layout().edges}>
        {([a, b]) => {
          const pa = () => layout().pts[a], pb = () => layout().pts[b];
          const on = () => hover() && (p.graph.nodes[a].path === hover() || p.graph.nodes[b].path === hover());
          return <line x1={pa().x} y1={pa().y} x2={pb().x} y2={pb().y} stroke={on() ? "var(--accent)" : "var(--line2)"} stroke-width={on() ? 1.6 : 1} />;
        }}
      </For>
      <For each={p.graph.nodes}>
        {(n, i) => {
          const q = () => layout().pts[i()];
          const isCenter = () => n.path === p.center;
          const dim = () => hover() != null && !linked(n.path);
          return (
            <g
              style={{ cursor: isCenter() ? "default" : "pointer", opacity: dim() ? 0.3 : 1, transition: "opacity .15s" }}
              onMouseEnter={() => setHover(n.path)}
              onMouseLeave={() => setHover(null)}
              onClick={() => !isCenter() && p.onOpen(n.path, n.module)}
            >
              <circle cx={q().x} cy={q().y} r={isCenter() ? 8 : n.depth === 1 ? 5.5 : 4} fill={kindColor(n.kind)}
                stroke={isCenter() ? "var(--text)" : "var(--card)"} stroke-width={isCenter() ? 2 : 1.5} />
              <Show when={isCenter() || n.depth === 1 || hover() === n.path}>
                <text x={q().x} y={q().y + (isCenter() ? 20 : 15)} text-anchor="middle" font-size="9.5"
                  fill={isCenter() ? "var(--text)" : "var(--muted)"} style={{ "pointer-events": "none" }}>
                  {n.title.length > 22 ? n.title.slice(0, 21) + "…" : n.title}
                </text>
              </Show>
            </g>
          );
        }}
      </For>
    </svg>
  );
}
