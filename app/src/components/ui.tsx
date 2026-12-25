import { createSignal, For, onCleanup, onMount, Show, createMemo, type JSX } from "solid-js";
import { type HeatDay } from "../lib/api";
import { DAYS, MOODS, MOOD_LABELS, monthGrid, monthTitle, parse, today as todayStr, addDays, shortDate } from "../lib/dates";
import { Toaster } from "solid-sonner";
import { Dialog } from "@kobalte/core/dialog";
import { Motion } from "solid-motionone";
import { G } from "../components/Icon";

// ---------- modal ----------
const modalStack: symbol[] = [];
/** Dialogs holding typed text that only their own button would save. */
const typedIn = new Set<symbol>();
export const typedForm = () => typedIn.size > 0;
const NOT_WRITING = new Set(["password", "search", "checkbox", "radio", "range", "color", "file"]);

export function Modal(p: { title: JSX.Element; onClose: () => void; children: JSX.Element; class?: string; width?: number; search?: boolean }) {
  // Escape closes only the top-most dialog (dialogs can open other dialogs)
  const me = Symbol();
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || modalStack[modalStack.length - 1] !== me) return;
    e.stopPropagation();
    p.onClose();
  };
  onMount(() => { modalStack.push(me); window.addEventListener("keydown", onKey, true); });
  onCleanup(() => { modalStack.splice(modalStack.indexOf(me), 1); typedIn.delete(me); window.removeEventListener("keydown", onKey, true); });
  const noteTyping = (e: Event) => { if (!p.search && !NOT_WRITING.has((e.target as HTMLInputElement).type)) typedIn.add(me); };
  // Kobalte (MIT) Dialog: focus trap, focus return, screen-reader labelling.
  // Our own context menus, number pop-ups and toasts live outside the dialog;
  // using them must not close it.
  const ours = (e: Event) => {
    const t = e.target as Element | null;
    if (t?.closest?.(".ctx, .num-pop, [data-sonner-toaster]")) e.preventDefault();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && p.onClose()} preventScroll={false}>
      <Dialog.Portal>
        <Dialog.Overlay class="overlay k-overlay" />
        <div class="k-pos">
          <Dialog.Content onInput={noteTyping} class={`modal ${p.class ?? ""}`} style={p.width ? { width: `${p.width}px` } : undefined}
            onInteractOutside={ours} onFocusOutside={ours} onEscapeKeyDown={(e) => e.preventDefault()}
            onOpenAutoFocus={(e) => {
              // put the cursor in the first text field (not on the close button);
              // dialogs that focus something themselves keep it
              e.preventDefault();
              const c = e.currentTarget as HTMLElement;
              queueMicrotask(() => {
                if (c.contains(document.activeElement)) return;
                const f = c.querySelector<HTMLElement>('input:not([type="checkbox"]):not([type="radio"]):not([disabled]), textarea, [contenteditable="true"]');
                (f ?? c).focus();
              });
            }}>
            <Motion.div initial={{ opacity: 0, scale: 0.97, y: 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ duration: 0.16, easing: [0.2, 0.8, 0.2, 1] }}>
              <Dialog.Title as="h3">{p.title}<Dialog.CloseButton class="icon-btn spacer" aria-label="Close"><G c="✕" /></Dialog.CloseButton></Dialog.Title>
              {p.children}
            </Motion.div>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}

// ---------- context menu ----------
export interface MenuItem { label: string; icon?: string; danger?: boolean; action?: () => void; sep?: boolean }
const [menu, setMenu] = createSignal<{ x: number; y: number; items: MenuItem[] } | null>(null);
export const openMenu = (e: MouseEvent, items: MenuItem[]) => {
  e.preventDefault();
  e.stopPropagation();
  setMenu({ x: Math.min(e.clientX, window.innerWidth - 190), y: Math.max(8, Math.min(e.clientY, window.innerHeight - items.length * 34 - 10)), items });
};
export function ContextMenuHost() {
  const close = () => setMenu(null);
  onMount(() => {
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
  });
  onCleanup(() => {
    window.removeEventListener("mousedown", close);
    window.removeEventListener("blur", close);
  });
  return (
    <Show when={menu()}>
      {(m) => (
        <div class="ctx" style={{ left: `${m().x}px`, top: `${m().y}px` }} onMouseDown={(e) => e.stopPropagation()}>
          <For each={m().items}>
            {(it) =>
              it.sep ? <hr /> : (
                <button style={it.danger ? { color: "var(--rose)" } : undefined} onClick={() => { close(); it.action?.(); }}>
                  <span style={{ width: "16px", display: "inline-grid", "place-items": "center" }}><G c={it.icon} size={14} /></span>{it.label}
                </button>
              )
            }
          </For>
        </div>
      )}
    </Show>
  );
}

export function Toasts() {
  return <Toaster position="bottom-center" gap={8} visibleToasts={4} closeButton={false} toastOptions={{ class: "cp-toast" }} />;
}

// ---------- mood ----------
export function MoodPicker(p: { value: number | null | undefined; onChange: (v: number | null) => void; small?: boolean }) {
  return (
    <div class={`moods ${p.small ? "sm" : ""}`}>
      <For each={MOODS}>
        {(m, i) => (
          <button
            class={p.value === i() + 1 ? "sel" : ""}
            title={MOOD_LABELS[i()]}
            onClick={() => p.onChange(p.value === i() + 1 ? null : i() + 1)}
          >{m}</button>
        )}
      </For>
    </div>
  );
}

// ---------- mini calendar ----------
export function MiniCalendar(p: { selected?: string; marks?: Set<string>; onPick: (d: string) => void; onMonth?: (anyDay: string) => void }) {
  const [month, setMonth] = createSignal(p.selected ?? todayStr());
  const shift = (n: number) => {
    const d = parse(month());
    const next = new Date(d.getFullYear(), d.getMonth() + n, 1);
    const s = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-01`;
    setMonth(s);
    p.onMonth?.(s);
  };
  const t = todayStr();
  return (
    <div>
      <div class="mcal-h">
        <span class="grow">{monthTitle(month())}</span>
        <button class="icon-btn" onClick={() => shift(-1)}><G c="‹" /></button>
        <button class="icon-btn" onClick={() => { setMonth(t); p.onMonth?.(t); }} title="This month">–</button>
        <button class="icon-btn" onClick={() => shift(1)}><G c="›" /></button>
      </div>
      <div class="mcal">
        <For each={DAYS}>{(d) => <span class="dn">{d[0]}</span>}</For>
        <For each={monthGrid(month())}>
          {(d) => (
            <button
              classList={{
                o: d.slice(0, 7) !== month().slice(0, 7),
                j: !!p.marks?.has(d),
                t: d === t,
                sel: d === p.selected,
              }}
              onClick={() => p.onPick(d)}
              title={shortDate(d)}
            >{parse(d).getDate()}</button>
          )}
        </For>
      </div>
    </div>
  );
}

// ---------- heatmap (weeks as columns, Monday on top) ----------
export function Heatmap(p: { days: HeatDay[]; color?: string; cell?: number; fit?: boolean; onPick?: (d: string) => void; label?: (d: HeatDay) => string }) {
  const cell = () => p.cell ?? 11;
  const gap = 2.5;
  const layout = createMemo(() => {
    if (!p.days.length) return { cells: [], weeks: 0 };
    const first = p.days[0].date;
    const offset = (parse(first).getDay() + 6) % 7;
    const cells = p.days.map((d, i) => ({ d, col: Math.floor((i + offset) / 7), row: (i + offset) % 7 }));
    return { cells, weeks: Math.floor((p.days.length - 1 + offset) / 7) + 1 };
  });
  const fill = (r: number | null) =>
    r == null ? "var(--line)" : r === 0 ? "color-mix(in srgb, var(--line2) 70%, transparent)" :
      `color-mix(in srgb, ${p.color ?? "var(--green)"} ${Math.round(25 + r * 75)}%, transparent)`;
  // fit: fill the whole box; cells stretch to the space instead of leaving blank room
  const [box, setBox] = createSignal({ w: 0, h: 0 });
  let host: HTMLDivElement | undefined;
  onMount(() => {
    if (!p.fit || !host) return;
    const ro = new ResizeObserver(() => setBox({ w: host!.clientWidth, h: host!.clientHeight }));
    ro.observe(host);
    onCleanup(() => ro.disconnect());
  });
  if (p.fit) {
    return (
      <div ref={host} style={{ width: "100%", height: "100%", "min-height": "40px" }}>
        <Show when={box().w > 0 && layout().weeks > 0}>
          {(() => {
            const cw = () => (box().w - gap * (layout().weeks - 1)) / layout().weeks;
            const ch = () => (box().h - gap * 6) / 7;
            return (
              <svg width={box().w} height={box().h} style={{ display: "block" }}>
                <For each={layout().cells}>
                  {(c) => (
                    <rect
                      x={c.col * (cw() + gap)} y={c.row * (ch() + gap)} width={Math.max(cw(), 2)} height={Math.max(ch(), 2)} rx={Math.min(2.5, cw() / 3, ch() / 3)}
                      fill={fill(c.d.ratio)}
                      style={{ cursor: p.onPick ? "pointer" : "default" }}
                      onClick={() => p.onPick?.(c.d.date)}
                    >
                      <title>{p.label ? p.label(c.d) : `${shortDate(c.d.date)}: ${c.d.ratio == null ? "nothing due" : Math.round(c.d.ratio * 100) + "%"}`}</title>
                    </rect>
                  )}
                </For>
              </svg>
            );
          })()}
        </Show>
      </div>
    );
  }
  return (
    <svg
      viewBox={`0 0 ${layout().weeks * (cell() + gap)} ${7 * (cell() + gap)}`}
      style={{ width: "100%", "max-height": "100%", display: "block" }}
      preserveAspectRatio="xMinYMin meet"
    >
      <For each={layout().cells}>
        {(c) => (
          <rect
            x={c.col * (cell() + gap)} y={c.row * (cell() + gap)} width={cell()} height={cell()} rx={2.5}
            fill={fill(c.d.ratio)}
            style={{ cursor: p.onPick ? "pointer" : "default" }}
            onClick={() => p.onPick?.(c.d.date)}
          >
            <title>{p.label ? p.label(c.d) : `${shortDate(c.d.date)}: ${c.d.ratio == null ? "nothing due" : Math.round(c.d.ratio * 100) + "%"}`}</title>
          </rect>
        )}
      </For>
    </svg>
  );
}

export function HeatLegend(p: { color?: string }) {
  return (
    <div class="heat-legend">
      Less
      <i style={{ background: "var(--line)" }} />
      <For each={[0.1, 0.4, 0.7, 1]}>{(r) => <i style={{ background: `color-mix(in srgb, ${p.color ?? "var(--green)"} ${Math.round(25 + r * 75)}%, transparent)` }} />}</For>
      More
    </div>
  );
}

// ---------- line chart for mood/energy with habit bars ----------
export interface ChartPoint { date: string; mood: number | null; energy: number | null; habits: number | null }
export function MoodChart(p: { points: ChartPoint[] }) {
  const W = 700, H = 200;
  const [hover, setHover] = createSignal<number | null>(null);
  let box!: HTMLDivElement;
  const x = (i: number) => (p.points.length <= 1 ? W / 2 : 8 + (i * (W - 16)) / (p.points.length - 1));
  const y = (v: number) => H - 8 - ((v - 1) / 4) * (H - 24);
  const path = (key: "mood" | "energy") => {
    let d = "";
    let pen = false;
    p.points.forEach((pt, i) => {
      const v = pt[key];
      if (v == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    });
    return d;
  };
  const onMove = (e: MouseEvent) => {
    const r = box.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (p.points.length - 1));
    setHover(Math.max(0, Math.min(p.points.length - 1, i)));
  };
  const barW = () => Math.max(2, (W / Math.max(p.points.length, 1)) * 0.5);
  return (
    <div ref={box} style={{ position: "relative", height: "100%", "min-height": "120px" }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: "100%", height: "100%", display: "block" }}>
        <For each={[1, 2, 3, 4, 5]}>{(g) => <line x1="0" x2={W} y1={y(g)} y2={y(g)} stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke" />}</For>
        <For each={p.points}>
          {(pt, i) => pt.habits != null && (
            <rect x={x(i()) - barW() / 2} width={barW()} y={H - 8 - pt.habits * 64} height={pt.habits * 64} rx="2" fill="var(--line2)" opacity=".7" />
          )}
        </For>
        <path d={path("energy")} fill="none" stroke="var(--teal)" stroke-width="2" stroke-dasharray="5 4" vector-effect="non-scaling-stroke" />
        <path d={path("mood")} fill="none" stroke="var(--rose)" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round" />
        <Show when={hover() != null}>
          <line x1={x(hover()!)} x2={x(hover()!)} y1="0" y2={H} stroke="var(--faint)" stroke-width="1" vector-effect="non-scaling-stroke" />
        </Show>
      </svg>
      <Show when={hover() != null && p.points[hover()!]}>
        {(pt) => (
          <div class="toast" style={{
            position: "absolute", top: "0", padding: "6px 10px", "font-size": "12px", "pointer-events": "none", animation: "none",
            left: `${Math.min(Math.max((hover()! / Math.max(p.points.length - 1, 1)) * 100, 10), 75)}%`,
          }}>
            <b>{shortDate(pt().date)}</b><br />
            Mood {pt().mood != null ? MOODS[pt().mood! - 1] : "–"} — Energy {pt().energy ?? "–"}/5 — Habits {pt().habits != null ? Math.round(pt().habits! * 100) + "%" : "–"}
          </div>
        )}
      </Show>
    </div>
  );
}

// ---------- ring ----------
export function Ring(p: { value: number; total: number; size?: number; color?: string }) {
  const size = () => p.size ?? 110;
  const r = () => size() / 2 - 9;
  const c = () => 2 * Math.PI * r();
  const frac = () => (p.total ? Math.min(p.value / p.total, 1) : 0);
  return (
    <svg width={size()} height={size()} viewBox={`0 0 ${size()} ${size()}`}>
      <circle cx={size() / 2} cy={size() / 2} r={r()} fill="none" stroke="var(--line)" stroke-width="10" />
      <circle
        cx={size() / 2} cy={size() / 2} r={r()} fill="none" stroke={p.color ?? "var(--green)"} stroke-width="10" stroke-linecap="round"
        stroke-dasharray={String(c())} stroke-dashoffset={String(c() * (1 - frac()))}
        transform={`rotate(-90 ${size() / 2} ${size() / 2})`} style={{ transition: "stroke-dashoffset .3s" }}
      />
      <text x="50%" y="50%" dy="7" text-anchor="middle" fill="var(--text)" font-size="21" font-weight="600">{p.value}/{p.total}</text>
    </svg>
  );
}

export const range = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
