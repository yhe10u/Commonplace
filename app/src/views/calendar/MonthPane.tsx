// The Month pane: a six-week grid of days with event chips you can drag between days.
import { For, Show } from "solid-js";
import { G } from "../../components/Icon";
import { addDays, DAYS, MONTHS, monthGrid, parse, today, weekStart } from "../../lib/dates";
import { type CalCtx, fmtH, toH } from "./model";

export function MonthPane(p: { cx: CalCtx }) {
  const { sel, select, toggle, paneStyle, byDate, newEvent, dragDay, openEvent } = p.cx;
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
}
