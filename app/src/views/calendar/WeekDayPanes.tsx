// The Week and Day panes: a header (and, for Day, a summary of the journal and habits) over a Timeline.
import { createResource, For, Show } from "solid-js";
import { Ico, G } from "../../components/Icon";
import { api } from "../../lib/api";
import { addDays, MOODS, parse, shortDate, today, weekStart } from "../../lib/dates";
import { dataVersion, openJournal } from "../../lib/store";
import { Timeline } from "./Timeline";
import { type CalCtx } from "./model";

export function WeekPane(p: { cx: CalCtx }) {
  const { sel, toggle, paneStyle } = p.cx;
  const days = () => Array.from({ length: 7 }, (_, i) => addDays(weekStart(sel()), i));
  return (
    <div class="cal-pane" style={paneStyle("week")}>
      <header>Week <b>{shortDate(days()[0])} – {shortDate(days()[6])}</b><span class="x" onClick={() => toggle("week")}><G c="✕" /></span></header>
      <div class="pbody flush tl-scroll"><Timeline cx={p.cx} days={days()} /></div>
    </div>
  );
}

export function DayPane(p: { cx: CalCtx }) {
  const { sel, toggle, paneStyle, heat } = p.cx;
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
      <div class="pbody flush tl-scroll"><Timeline cx={p.cx} days={[sel()]} /></div>
    </div>
  );
}
