// More ways to look at a collection: list, calendar, timeline and chart.
// Each takes the same records the table and board get, already filtered and sorted.
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { type Module, type RecordData, type View } from "../lib/api";
import { asText, fieldOf, fmtTotal, isChoice, optionColor, OPTION_COLORS, rowGroups, valueOf, viewFields } from "../lib/collections";
import { addDays, DAYS, monthGrid, monthTitle, parse, shortDate, today, ymd } from "../lib/dates";
import { FieldValue, Pill } from "../components/Fields";
import { G } from "../components/Icon";

type P = { module: Module; view: View; records: RecordData[]; open: (path: string) => void };
const ISO = /^\d{4}-\d{2}-\d{2}/;
const dateOf = (r: RecordData, key?: string) => { const v = key ? valueOf(r, key) : undefined; return typeof v === "string" && ISO.test(v) ? v.slice(0, 10) : null; };
const dayDiff = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86400000);
/** Colour a record by the first Status/Select field, so views read at a glance. */
const colorField = (m: Module, v: View) => fieldOf(m, v.groupBy) && isChoice(fieldOf(m, v.groupBy)) ? fieldOf(m, v.groupBy)! : m.fields.find((f) => f.type === "status") ?? m.fields.find(isChoice);
const recColor = (m: Module, v: View, r: RecordData) => {
  const f = colorField(m, v);
  const x = f ? valueOf(r, f.key) : undefined;
  return f && x ? optionColor(f, String(Array.isArray(x) ? x[0] : x)) : m.color;
};
const FIELD_PICK = (m: Module, v: View) => viewFields(m, v);

// ---------- list ----------
export function ListView(p: P) {
  const cols = () => FIELD_PICK(p.module, p.view).slice(0, 4);
  const groups = () => (p.view.groupBy ? rowGroups(p.module, p.view, p.records).filter((g) => g.items.length) : [{ label: "", color: undefined as string | undefined, items: p.records }]);
  return (
    <div class="lv">
      <For each={groups()}>
        {(g) => (
          <>
            <Show when={g.label}><div class="lv-g"><Show when={g.color} fallback={<b>{g.label}</b>}><Pill color={g.color!}>{g.label}</Pill></Show><span class="faint">{g.items.length}</span></div></Show>
            <For each={g.items}>
              {(r) => (
                <div class="lv-row" role="button" tabindex="0" onClick={() => p.open(r.path)} onKeyDown={(e) => e.key === "Enter" && p.open(r.path)}>
                  <span class="lv-dot" style={{ background: recColor(p.module, p.view, r) }} />
                  <b class="lv-t">{r.title}</b>
                  <span class="lv-f"><For each={cols()}>{(f) => <Show when={r.values[f.key] != null && r.values[f.key] !== ""}><span><FieldValue field={f} value={r.values[f.key]} /></span></Show>}</For></span>
                </div>
              )}
            </For>
          </>
        )}
      </For>
    </div>
  );
}

// ---------- calendar ----------
export function CalendarView(p: P & { create?: (title: string, values?: Record<string, any>) => Promise<any> }) {
  const df = () => p.view.dateField ?? p.module.fields.find((f) => f.type === "date")?.key;
  const [anchor, setAnchor] = createSignal(today());
  const days = createMemo(() => monthGrid(anchor()));
  const byDay = createMemo(() => {
    const m = new Map<string, RecordData[]>();
    for (const r of p.records) { const d = dateOf(r, df()); if (d) m.set(d, [...(m.get(d) ?? []), r]); }
    return m;
  });
  const undated = () => p.records.filter((r) => !dateOf(r, df())).length;
  const move = (n: number) => { const d = parse(anchor()); setAnchor(ymd(new Date(d.getFullYear(), d.getMonth() + n, 1))); };
  const month = () => parse(anchor()).getMonth();
  return (
    <Show when={df()} fallback={<div class="empty">This calendar needs a Date field. Edit the view to pick one.</div>}>
      <div class="cv">
        <div class="cv-h">
          <b>{monthTitle(anchor())}</b>
          <span class="faint">{fieldOf(p.module, df())?.name}</span>
          <span class="spacer" />
          <button class="icon-btn" onClick={() => move(-1)} title="Previous month"><G c="‹" /></button>
          <button class="btn sm" onClick={() => setAnchor(today())}>Today</button>
          <button class="icon-btn" onClick={() => move(1)} title="Next month"><G c="›" /></button>
        </div>
        <div class="cv-grid">
          <For each={DAYS}>{(d) => <div class="cv-dow">{d}</div>}</For>
          <For each={days()}>
            {(d) => {
              const items = () => byDay().get(d) ?? [];
              return (
                <div class="cv-day" classList={{ out: parse(d).getMonth() !== month(), "cv-today": d === today() }}>
                  <div class="cv-n">
                    <span>{parse(d).getDate()}</span>
                    <Show when={p.create}><button class="cv-add" title="Add on this day" onClick={() => p.create!("Untitled", { [df()!]: d })}>+</button></Show>
                  </div>
                  <For each={items().slice(0, 3)}>
                    {(r) => <button class="cv-chip" style={{ "--c": recColor(p.module, p.view, r) }} title={r.title} onClick={() => p.open(r.path)}>{r.title}</button>}
                  </For>
                  <Show when={items().length > 3}><span class="cv-more">+{items().length - 3} more</span></Show>
                </div>
              );
            }}
          </For>
        </div>
        <Show when={undated()}><div class="faint cv-foot">{undated()} without a date</div></Show>
      </div>
    </Show>
  );
}

// ---------- timeline ----------
export function TimelineView(p: P & { labelW?: number; compact?: boolean }) {
  const LW = () => p.labelW ?? 190;
  const sf = () => p.view.dateField ?? p.module.fields.find((f) => f.type === "date")?.key;
  const ef = () => p.view.endField && p.view.endField !== sf() ? p.view.endField : undefined;
  const [zoom, setZoom] = createSignal<"week" | "month">("month");
  const dayW = () => (zoom() === "week" ? 30 : 12);
  const items = createMemo(() => p.records.map((r) => {
    // a record with only an end date still shows, as a one-day marker on that date
    const s = dateOf(r, sf()) ?? dateOf(r, ef());
    const e = dateOf(r, ef()) ?? s;
    return s ? { r, s, e: e! < s ? s : e! } : null;
  }).filter((x): x is { r: RecordData; s: string; e: string } => !!x));
  const undated = () => p.records.length - items().length;
  const range = createMemo(() => {
    const all = items();
    const t = today();
    const lo = all.reduce((a, x) => (x.s < a ? x.s : a), all[0]?.s ?? t);
    const hi = all.reduce((a, x) => (x.e > a ? x.e : a), all[0]?.e ?? t);
    const from = addDays(lo < t ? lo : t, -3), to = addDays(hi > t ? hi : t, 10);
    return { from, n: Math.max(dayDiff(from, to), 28) };
  });
  const ticks = () => Array.from({ length: Math.ceil(range().n / (zoom() === "week" ? 7 : 1)) }, (_, i) => addDays(range().from, i * (zoom() === "week" ? 7 : 1)))
    .filter((d, i) => zoom() === "week" || i === 0 || parse(d).getDate() === 1 || parse(d).getDate() === 15);
  const rows = createMemo(() => {
    const f = p.view.groupBy ? fieldOf(p.module, p.view.groupBy) : undefined;
    if (!f) return [{ label: "", color: undefined as string | undefined, items: items() }];
    const gs = rowGroups(p.module, p.view, items().map((x) => x.r)).filter((g) => g.items.length);
    return gs.map((g) => ({ label: g.label, color: g.color, items: g.items.map((r) => items().find((x) => x.r.path === r.path)!) }));
  });
  const left = (d: string) => dayDiff(range().from, d) * dayW();
  // open with today in view, a third of the way in
  let scroller: HTMLDivElement | undefined;
  createEffect(on([range, zoom], () => queueMicrotask(() => { if (scroller) scroller.scrollLeft = Math.max(0, left(today()) - (scroller.clientWidth - LW()) / 3); })));
  return (
    <Show when={sf()} fallback={<div class="empty">This timeline needs a Date field. Edit the view to pick one.</div>}>
      <div class="tv">
        <div class="cv-h" style={{ display: p.compact ? "none" : undefined }}>
          <b>{p.compact ? "" : `${fieldOf(p.module, sf())?.name}${ef() ? ` → ${fieldOf(p.module, ef())?.name}` : ""}`}</b>
          <span class="spacer" />
          <div class="seg sm"><button class={zoom() === "week" ? "on" : ""} onClick={() => setZoom("week")}>Days</button><button class={zoom() === "month" ? "on" : ""} onClick={() => setZoom("month")}>Months</button></div>
        </div>
        <div class="tv-scroll" ref={scroller}>
          <div class="tv-inner" style={{ width: `${range().n * dayW() + LW()}px`, "--lw": `${LW()}px` }}>
            <div class="tv-axis">
              <div class="tv-lab" />
              <div class="tv-track" style={{ width: `${range().n * dayW()}px` }}>
                <For each={ticks()}>{(d) => <span class="tv-tick" style={{ left: `${left(d)}px` }}>{zoom() === "week" ? shortDate(d).replace(/^\w+, /, "") : parse(d).getDate() === 1 || (d === range().from && parse(d).getDate() <= 20) ? monthTitle(d) : ""}</span>}</For>
              </div>
            </div>
            <For each={rows()}>
              {(g) => (
                <>
                  <Show when={g.label}><div class="tv-g"><div class="tv-lab"><Show when={g.color} fallback={<b>{g.label}</b>}><Pill color={g.color!}>{g.label}</Pill></Show></div></div></Show>
                  <For each={g.items}>
                    {(x) => (
                      <div class="tv-row">
                        <button class="tv-lab" title={x.r.title} onClick={() => p.open(x.r.path)}>{x.r.title}</button>
                        <div class="tv-track" style={{ width: `${range().n * dayW()}px` }}>
                          <button class="tv-bar" style={{ left: `${left(x.s)}px`, width: `${Math.max(dayDiff(x.s, x.e) + 1, 1) * dayW() - 2}px`, "--c": recColor(p.module, p.view, x.r) }}
                            title={`${x.r.title}: ${shortDate(x.s)}${x.e !== x.s ? ` to ${shortDate(x.e)}` : ""}`} onClick={() => p.open(x.r.path)}>
                            <span>{dayDiff(x.s, x.e) >= 3 || zoom() === "week" ? x.r.title : ""}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </For>
                </>
              )}
            </For>
            <div class="tv-now" style={{ left: `${LW() + left(today()) + dayW() / 2}px` }} title="Today" />
          </div>
        </div>
        <Show when={undated()}><div class="faint cv-foot">{undated()} without a date</div></Show>
      </div>
    </Show>
  );
}

// ---------- chart ----------
export function ChartView(p: P) {
  const gf = () => fieldOf(p.module, p.view.groupBy);
  const mf = () => fieldOf(p.module, p.view.measure);
  const data = createMemo(() => {
    const f = gf();
    if (!f) return [] as { label: string; value: number; color: string }[];
    const map = new Map<string, { value: number; color?: string }>();
    for (const r of p.records) {
      const raw = valueOf(r, f.key);
      const keys = f.type === "date" ? [typeof raw === "string" && ISO.test(raw) ? raw.slice(0, 7) : ""] : Array.isArray(raw) ? raw.map(String) : [raw == null || raw === "" ? "" : asText(raw)];
      const add = mf() ? Number(valueOf(r, mf()!.key)) || 0 : 1;
      for (const k of keys) { const e = map.get(k) ?? { value: 0 }; e.value += add; map.set(k, e); }
    }
    let list = [...map.entries()].map(([k, e]) => ({ label: k || `No ${f.name.toLowerCase()}`, key: k, value: e.value, color: isChoice(f) && k ? optionColor(f, k) : undefined as string | undefined }));
    if (isChoice(f)) { const order = (f.options ?? []).map((o) => o.value as string); list.sort((a, b) => (order.indexOf(a.key) + 99) % 99 - (order.indexOf(b.key) + 99) % 99); }
    else if (f.type === "date") list.sort((a, b) => a.key.localeCompare(b.key));
    else list.sort((a, b) => b.value - a.value);
    return list.slice(0, 14).map((x, i) => ({ label: f.type === "date" && x.key ? monthTitle(`${x.key}-01`) : x.label, value: x.value, color: x.color ?? p.module.color ?? OPTION_COLORS[i % OPTION_COLORS.length] }));
  });
  const totalV = () => data().reduce((a, x) => a + x.value, 0);
  const max = () => Math.max(1, ...data().map((x) => x.value));
  const fmt = (n: number) => (mf() ? fmtTotal(n, "sum") : String(n));
  const donut = createMemo(() => {
    const R = 52, C = 2 * Math.PI * R;
    let acc = 0;
    return data().map((x) => { const len = totalV() ? (x.value / totalV()) * C : 0; const seg = { ...x, len, off: -acc, C, R }; acc += len; return seg; });
  });
  return (
    <Show when={gf()} fallback={<div class="empty">This chart needs a field to group by. Edit the view to pick one.</div>}>
      <div class="chv">
        <div class="cv-h"><b>{mf() ? `${mf()!.name}, by ${gf()!.name.toLowerCase()}` : `Records by ${gf()!.name.toLowerCase()}`}</b><span class="spacer" /><span class="faint">{fmt(totalV())} total</span></div>
        <Show when={p.view.chart === "donut"} fallback={
          <div class="chv-bars">
            <For each={data()}>
              {(x) => (
                <div class="chv-row">
                  <span class="chv-l" title={x.label}>{x.label}</span>
                  <span class="chv-track"><i style={{ width: `${(x.value / max()) * 100}%`, background: x.color }} /></span>
                  <span class="chv-v">{fmt(x.value)}</span>
                </div>
              )}
            </For>
          </div>
        }>
          <div class="chv-donut">
            <svg viewBox="0 0 140 140" width="180" height="180" role="img" aria-label="Donut chart">
              <g transform="rotate(-90 70 70)">
                <For each={donut()}>{(s) => <circle cx="70" cy="70" r={s.R} fill="none" stroke={s.color} stroke-width="22" stroke-dasharray={`${Math.max(s.len - 1.5, 0)} ${s.C}`} stroke-dashoffset={s.off} />}</For>
              </g>
              <text x="70" y="68" text-anchor="middle" font-size="20" font-weight="600" fill="currentColor">{fmt(totalV())}</text>
              <text x="70" y="86" text-anchor="middle" font-size="10" fill="var(--faint)">total</text>
            </svg>
            <div class="chv-leg">
              <For each={data()}>{(x) => <div><i style={{ background: x.color }} /><span>{x.label}</span><b>{fmt(x.value)}</b></div>}</For>
            </div>
          </div>
        </Show>
        <Show when={!data().length}><div class="empty">Nothing to chart yet.</div></Show>
      </div>
    </Show>
  );
}
