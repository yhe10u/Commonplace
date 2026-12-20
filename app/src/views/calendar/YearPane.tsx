// The Year pane: twelve small months, coloured by habits, mood or events.
import { createMemo, For } from "solid-js";
import { G } from "../../components/Icon";
import { addDays, DAYS, MONTHS, pad, parse, shortDate, today, wd, weekStart } from "../../lib/dates";
import { type CalCtx, type Prefs } from "./model";

export function YearPane(p: { cx: CalCtx }) {
  const { sel, select, prefs, setPrefs, toggle, paneStyle, byDate, heat, moods } = p.cx;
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
}
