// The hour-by-hour timeline used by the Week and Day panes: all-day row, overlapping events in
// lanes, drag to move or resize a day's block, drag on empty space to sketch a new event.
import { createEffect, createSignal, For, onMount, Show } from "solid-js";
import { G } from "../../components/Icon";
import { type CalEvent } from "../../lib/api";
import { DAYS, today } from "../../lib/dates";
import { type CalCtx, fmtH, H0, H1, hhmm, hourLabel, nowH, RH, toH } from "./model";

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

export function Timeline(p: { cx: CalCtx; days: string[]; summary?: boolean }) {
  const { sel, select, byDate, heat, movable, cantMove, moveTo, newEvent, dragDay, openEvent, editing, setEditing } = p.cx;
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
}
