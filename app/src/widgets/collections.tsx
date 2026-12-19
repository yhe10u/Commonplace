// Dashboard widgets that read any collection: a scorecard (count/sum/average),
// a bar chart (by a field's options, or per month of a date field) and a list.
import { createMemo, createResource, For, Show } from "solid-js";
import { Ico, iconText } from "../components/Icon";
import { api, type Module, type RecordData } from "../lib/api";
import { applyView, coverFieldOf, fieldOf, imageSrc, isChoice, matches, numericField, optionColor, showsImage, valueOf } from "../lib/collections";
import { MONTHS, today } from "../lib/dates";
import { dataVersion, openCollection } from "../lib/store";
import { FieldValue } from "../components/Fields";
import type { WidgetProps } from "./basic";
import { ChartView, TimelineView } from "../views/CollectionViews";
import type { View } from "../lib/api";

const load = async (id: string): Promise<{ m: Module; rs: RecordData[] } | null> => {
  const m = (await api.modules()).find((x) => x.id === id);
  return m ? { m, rs: await api.records(id) } : null;
};
const useData = (p: WidgetProps) =>
  createResource(() => (p.widget.config.module ? [p.widget.config.module as string, dataVersion()] as const : null), ([id]) => load(id))[0];
/** The optional "only where <field> is <value>" filter every widget supports. */
const filtered = (p: WidgetProps, rs: RecordData[]) => {
  const c = p.widget.config;
  return c.filterField ? rs.filter((r) => matches(r, { field: c.filterField, op: c.filterValue === "__empty" ? "empty" : "is", value: c.filterValue })) : rs;
};
const Unset = () => <div class="empty">Pick a collection in this widget's ⚙ settings.</div>;

export function CollectionStat(p: WidgetProps) {
  const data = useData(p);
  const value = createMemo(() => {
    const d = data();
    if (!d) return null;
    const rs = filtered(p, d.rs);
    const c = p.widget.config;
    if (!c.agg || c.agg === "count") return { v: rs.length, unit: rs.length === 1 ? "record" : "records" };
    const nums = rs.map((r) => Number(valueOf(r, c.field))).filter((n) => !Number.isNaN(n) && n !== 0);
    const total = nums.reduce((a, b) => a + b, 0);
    const name = fieldOf(d.m, c.field)?.name.toLowerCase() ?? "";
    return c.agg === "sum" ? { v: Math.round(total * 10) / 10, unit: name } : { v: nums.length ? (total / nums.length).toFixed(1) : "–", unit: `avg ${name}` };
  });
  return (
    <Show when={p.widget.config.module} fallback={<Unset />}>
      <div style={{ display: "flex", "flex-direction": "column", height: "100%", cursor: "pointer" }} onClick={() => !p.editing && openCollection(p.widget.config.module)}>
        <span class="k"><Ico v={data()?.m.icon} /> {p.widget.config.title || data()?.m.name}</span>
        <span class="v">{value()?.v ?? "…"} <small>{value()?.unit}</small></span>
        <span class="d">{p.widget.config.filterField ? `${fieldOf(data()?.m!, p.widget.config.filterField)?.name ?? ""}: ${p.widget.config.filterValue === "__empty" ? "empty" : p.widget.config.filterValue}` : `in ${data()?.m.name ?? ""}`}</span>
      </div>
    </Show>
  );
}

/** The chart the widget draws when it follows a chart view, or uses donut / a measure. */
const chartViewFor = (p: WidgetProps, m: Module): View | null => {
  const c = p.widget.config;
  if (c.viewId) return m.views.find((v) => v.id === c.viewId && v.type === "chart") ?? null;
  if (c.style === "donut" || c.measure) return { id: "", name: "", type: "chart", fields: [], filters: [], groupBy: c.field, measure: c.measure || undefined, chart: c.style === "donut" ? "donut" : "bars" };
  return null;
};

export function CollectionChart(p: WidgetProps) {
  const data = useData(p);
  const asView = createMemo(() => (data() ? chartViewFor(p, data()!.m) : null));
  return (
    <Show when={p.widget.config.module} fallback={<Unset />}>
    <Show when={data()}>
    <Show when={asView()} fallback={<LegacyChart {...p} />}>
      {(v) => (
        <>
          <div class="w-h"><span class="t"><Ico v={data()?.m.icon} /> {p.widget.config.title || `${data()!.m.name}${v().name ? ` — ${v().name}` : ""}`}</span><span class="more" style={{ cursor: "pointer" }} onClick={() => !p.editing && openCollection(p.widget.config.module)}>Open →</span></div>
          <div class="w-body w-chart"><ChartView module={data()!.m} view={v()} records={applyView(data()!.m, v(), filtered(p, data()!.rs))} open={() => {}} /></div>
        </>
      )}
    </Show>
    </Show>
    </Show>
  );
}

/** A collection's records as bars on a timeline: follows a Timeline view, or uses the fields picked here. */
export function CollectionTimeline(p: WidgetProps) {
  const data = useData(p);
  const view = createMemo<View | null>(() => {
    const d = data();
    if (!d) return null;
    const c = p.widget.config;
    if (c.viewId) return d.m.views.find((v) => v.id === c.viewId && v.type === "timeline") ?? null;
    const dates = d.m.fields.filter((f) => f.type === "date");
    return { id: "", name: "", type: "timeline", fields: [], filters: [], dateField: c.field ?? dates[0]?.key, endField: c.endField ?? dates[1]?.key, groupBy: c.groupBy || undefined };
  });
  return (
    <Show when={p.widget.config.module} fallback={<Unset />}>
      <Show when={data() && view()}>
        <div class="w-h"><span class="t"><Ico v={data()!.m.icon} /> {p.widget.config.title || `${data()!.m.name}${view()!.name ? ` — ${view()!.name}` : " timeline"}`}</span><span class="more" style={{ cursor: "pointer" }} onClick={() => !p.editing && openCollection(p.widget.config.module)}>Open →</span></div>
        <div class="w-body w-tl">
          <TimelineView module={data()!.m} view={view()!} records={applyView(data()!.m, view()!, filtered(p, data()!.rs))} labelW={130} compact
            open={(path) => !p.editing && openCollection(p.widget.config.module, path)} />
        </div>
      </Show>
    </Show>
  );
}

function LegacyChart(p: WidgetProps) {
  const data = useData(p);
  const bars = createMemo(() => {
    const d = data();
    if (!d) return [];
    const rs = filtered(p, d.rs);
    const f = fieldOf(d.m, p.widget.config.field);
    if (!f) return [];
    if (f.type === "date") {
      // records per month over the last 12 months
      const now = new Date(today());
      return Array.from({ length: 12 }, (_, i) => {
        const dt = new Date(now.getFullYear(), now.getMonth() - 11 + i, 1);
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
        return { label: MONTHS[dt.getMonth()].slice(0, 3), n: rs.filter((r) => String(valueOf(r, f.key) ?? "").startsWith(key)).length, color: d.m.color || "var(--data, var(--accent))" };
      });
    }
    if (isChoice(f)) {
      return (f.options ?? []).map((o) => ({
        label: o.value, color: o.color,
        n: rs.filter((r) => { const v = valueOf(r, f.key); return Array.isArray(v) ? v.includes(o.value) : v === o.value; }).length,
      }));
    }
    if (f.type === "rating") return [1, 2, 3, 4, 5].map((n) => ({ label: "★".repeat(n), n: rs.filter((r) => Number(valueOf(r, f.key)) === n).length, color: "var(--data, var(--accent))" }));
    return [];
  });
  const max = () => Math.max(1, ...bars().map((b) => b.n));
  const horizontal = () => fieldOf(data()?.m!, p.widget.config.field)?.type !== "date";
  return (
    <Show when={p.widget.config.module && p.widget.config.field} fallback={<Unset />}>
    <Show when={data()}>
      <div class="w-h"><span class="t"><Ico v={data()?.m.icon} /> {p.widget.config.title || `${data()?.m.name ?? ""} by ${fieldOf(data()?.m!, p.widget.config.field)?.name.toLowerCase() ?? ""}`}</span><span class="more">{filtered(p, data()?.rs ?? []).length} total</span></div>
      <div class="w-body">
        <Show when={horizontal()} fallback={
          <div class="vbars">
            <For each={bars()}>{(b) => <div class="vbar" title={`${b.label}: ${b.n}`}><i style={{ height: `${(b.n / max()) * 100}%`, background: b.color }} /><span>{b.label}</span></div>}</For>
          </div>
        }>
          <div class="hbars">
            <For each={bars()}>{(b) => <div class="hbar"><span class="lbl">{b.label}</span><span class="track"><i style={{ width: `${(b.n / max()) * 100}%`, background: b.color }} /></span><span class="n">{b.n}</span></div>}</For>
          </div>
        </Show>
      </div>
    </Show>
    </Show>
  );
}

export function CollectionList(p: WidgetProps) {
  const data = useData(p);
  const rows = createMemo(() => {
    const d = data();
    if (!d) return [];
    const view = d.m.views.find((v) => v.id === p.widget.config.viewId) ?? d.m.views[0];
    return applyView(d.m, view, filtered(p, d.rs)).slice(0, Number(p.widget.config.limit ?? 8));
  });
  const coverField = () => (data() ? coverFieldOf(data()!.m)?.key : undefined);
  const showField = () => data()?.m.fields.find((f) => f.key !== p.widget.config.filterField && (f.type === "status" || f.type === "rating" || f.type === "select"));
  return (
    <Show when={p.widget.config.module} fallback={<Unset />}>
      <div class="w-h">
        <span class="t"><Ico v={data()?.m.icon} /> {p.widget.config.title || data()?.m.name}</span>
        <a class="more" style={{ cursor: "pointer" }} onClick={() => openCollection(p.widget.config.module)}>Open →</a>
      </div>
      <div class="w-body">
        <Show when={p.widget.config.style === "covers"} fallback={
          <For each={rows()} fallback={<div class="empty">Nothing here yet</div>}>
            {(r) => (
              <div role="button" tabindex="0" class="li row" onClick={() => openCollection(p.widget.config.module, r.path)}>
                <span class="t grow" style={{ margin: 0 }}>{r.title}</span>
                <Show when={showField()}>{(f) => <FieldValue field={f()} value={valueOf(r, f().key)} />}</Show>
              </div>
            )}
          </For>
        }>
          <div class="mini-shelf">
            <For each={rows()}>
              {(r) => (
                <div role="button" tabindex="0" class="mini-book" onClick={() => openCollection(p.widget.config.module, r.path)} title={r.title}>
                  <Show when={coverField() && showsImage(fieldOf(data()?.m, coverField()!), valueOf(r, coverField()!))} fallback={<div class="mini-cover" style={{ background: `color-mix(in srgb, ${data()?.m.color || "var(--data, var(--accent))"} 30%, var(--card2))` }}>{r.title.slice(0, 1)}</div>}>
                    <img class="mini-cover" src={imageSrc(valueOf(r, coverField()!))} alt="" />
                  </Show>
                  <span>{r.title}</span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  );
}

/** Settings shared by the three collection widgets (shown in the widget ⚙ dialog). */
export function CollectionSettings(p: { type: string; config: Record<string, any>; set: (k: string, v: any) => void }) {
  const [mods] = createResource(() => api.modules());
  const m = () => mods()?.find((x) => x.id === p.config.module);
  const filterField = () => (m() ? fieldOf(m()!, p.config.filterField) : undefined);
  return (
    <>
      <label class="field"><span>Collection</span>
        <select value={p.config.module ?? ""} onChange={(e) => { p.set("module", e.currentTarget.value); p.set("field", undefined); p.set("filterField", undefined); p.set("viewId", undefined); p.set("measure", undefined); p.set("endField", undefined); p.set("groupBy", undefined); }}>
          <option value="">Pick one…</option>
          <For each={mods()}>{(x) => <option value={x.id}>{iconText(x.icon)} {x.name}</option>}</For>
        </select>
        <Show when={mods() && !mods()!.length}><small class="faint">No collections yet. Create one from the sidebar first.</small></Show>
      </label>
      <Show when={m()}>
        <Show when={p.type === "collection_stat"}>
          <label class="field"><span>Show</span>
            <select value={p.config.agg ?? "count"} onChange={(e) => p.set("agg", e.currentTarget.value)}>
              <option value="count">Number of records</option><option value="sum">Sum of a number field</option><option value="avg">Average of a number field</option>
            </select>
          </label>
          <Show when={p.config.agg && p.config.agg !== "count"}>
            <label class="field"><span>Number field</span>
              <select value={p.config.field ?? ""} onChange={(e) => p.set("field", e.currentTarget.value)}>
                <option value="">Pick…</option>
                <For each={m()!.fields.filter((f) => f.type === "number" || f.type === "rating")}>{(f) => <option value={f.key}>{f.name}</option>}</For>
              </select>
            </label>
          </Show>
        </Show>
        <Show when={p.type === "collection_timeline"}>
          <label class="field"><span>Timeline</span>
            <select value={p.config.viewId ?? ""} onChange={(e) => p.set("viewId", e.currentTarget.value || undefined)}>
              <option value="">Set it up here</option>
              <For each={m()!.views.filter((v) => v.type === "timeline")}>{(v) => <option value={v.id}>▭ Same as the “{v.name}” view</option>}</For>
            </select>
          </label>
          <Show when={!p.config.viewId}>
            <Show when={m()!.fields.some((f) => f.type === "date")} fallback={<small class="faint">This collection has no Date field. Add one in its builder to use a timeline.</small>}>
              <div class="row">
                <label class="field grow"><span>Starts on</span>
                  <select value={p.config.field ?? m()!.fields.find((f) => f.type === "date")?.key ?? ""} onChange={(e) => p.set("field", e.currentTarget.value)}>
                    <For each={m()!.fields.filter((f) => f.type === "date")}>{(f) => <option value={f.key}>{f.name}</option>}</For>
                  </select>
                </label>
                <label class="field grow"><span>Ends on</span>
                  <select value={p.config.endField ?? m()!.fields.filter((f) => f.type === "date")[1]?.key ?? ""} onChange={(e) => p.set("endField", e.currentTarget.value || undefined)}>
                    <option value="">No end</option>
                    <For each={m()!.fields.filter((f) => f.type === "date")}>{(f) => <option value={f.key}>{f.name}</option>}</For>
                  </select>
                </label>
              </div>
              <label class="field"><span>Group rows by</span>
                <select value={p.config.groupBy ?? ""} onChange={(e) => p.set("groupBy", e.currentTarget.value || undefined)}>
                  <option value="">No groups</option>
                  <For each={m()!.fields.filter(isChoice)}>{(f) => <option value={f.key}>{f.name}</option>}</For>
                </select>
              </label>
            </Show>
          </Show>
        </Show>
        <Show when={p.type === "collection_chart"}>
          <label class="field"><span>Chart</span>
            <select value={p.config.viewId ?? ""} onChange={(e) => p.set("viewId", e.currentTarget.value || undefined)}>
              <option value="">Set it up here</option>
              <For each={m()!.views.filter((v) => v.type === "chart")}>{(v) => <option value={v.id}>◔ Same as the “{v.name}” view</option>}</For>
            </select>
            <Show when={!m()!.views.some((v) => v.type === "chart")}><small class="faint">Tip: add a Chart view to the collection and this widget can follow it.</small></Show>
          </label>
        </Show>
        <Show when={p.type === "collection_chart" && !p.config.viewId}>
          <div class="row">
            <label class="field grow"><span>Style</span>
              <div class="seg">
                <button class={(p.config.style ?? "bars") === "bars" ? "on" : ""} onClick={() => p.set("style", "bars")}>Bars</button>
                <button class={p.config.style === "donut" ? "on" : ""} onClick={() => p.set("style", "donut")}>Donut</button>
              </div>
            </label>
            <label class="field grow"><span>Measure</span>
              <select value={p.config.measure ?? ""} onChange={(e) => p.set("measure", e.currentTarget.value || undefined)}>
                <option value="">Number of records</option>
                <For each={m()!.fields.filter((f) => numericField(f))}>{(f) => <option value={f.key}>Total {f.name}</option>}</For>
              </select>
            </label>
          </div>
          <label class="field"><span>{p.config.style === "donut" ? "Slices by" : "Bars by"}</span>
            <select value={p.config.field ?? ""} onChange={(e) => p.set("field", e.currentTarget.value)}>
              <option value="">Pick a field…</option>
              <For each={m()!.fields.filter((f) => isChoice(f) || f.type === "date" || f.type === "rating")}>{(f) => <option value={f.key}>{f.name}{f.type === "date" ? " (per month)" : ""}</option>}</For>
            </select>
          </label>
        </Show>
        <Show when={p.type === "collection_list"}>
          <label class="field"><span>Order like the view</span>
            <select value={p.config.viewId ?? m()!.views[0]?.id ?? ""} onChange={(e) => p.set("viewId", e.currentTarget.value)}>
              <For each={m()!.views}>{(v) => <option value={v.id}>{v.name}</option>}</For>
            </select>
          </label>
          <div class="row">
            <label class="field grow"><span>Style</span>
              <select value={p.config.style ?? "list"} onChange={(e) => p.set("style", e.currentTarget.value)}><option value="list">List</option><option value="covers">Covers</option></select>
            </label>
            <label class="field" style={{ width: "100px" }}><span>Show up to</span><input type="number" min="1" max="30" value={p.config.limit ?? 8} onInput={(e) => p.set("limit", Number(e.currentTarget.value))} /></label>
          </div>
        </Show>
        <div class="field"><span>Only records where (optional)</span>
          <div class="row">
            <select class="input" value={p.config.filterField ?? ""} onChange={(e) => { p.set("filterField", e.currentTarget.value || undefined); p.set("filterValue", undefined); }}>
              <option value="">All records</option>
              <For each={m()!.fields.filter((f) => isChoice(f) || f.type === "checkbox")}>{(f) => <option value={f.key}>{f.name} is…</option>}</For>
            </select>
            <Show when={filterField()}>
              <select class="input grow" value={p.config.filterValue ?? ""} onChange={(e) => p.set("filterValue", e.currentTarget.value)}>
                <option value="">Pick…</option>
                <Show when={filterField()!.type === "checkbox"} fallback={<For each={filterField()!.options ?? []}>{(o) => <option value={o.value}>{o.value}</option>}</For>}>
                  <option value="true">checked</option>
                </Show>
                <option value="__empty">(empty)</option>
              </select>
            </Show>
          </div>
        </div>
      </Show>
    </>
  );
}

export { optionColor };
