// Live preview for the collection builder: shows how the collection being
// edited will look, using example rows (or invented ones) in each view.
import { createMemo, createSignal, For, Show } from "solid-js";
import { type Field, type Module, type RecordData, type View } from "../lib/api";
import { fmtTotal, isChoice, rowGroups, total, totalLabel } from "../lib/collections";
import { addDays, today } from "../lib/dates";
import { renderMarkdown } from "../lib/reader";
import { Counts } from "./Counts";
import { CardField, FieldValue } from "./Fields";
import { G, Ico } from "./Icon";
import { CalendarView, ChartView, ListView, TimelineView } from "../views/CollectionViews";

const VIEW_ICON: Record<string, string> = { table: "☰", board: "▥", gallery: "▦", list: "≡", calendar: "▣", timeline: "▭", chart: "◔" };
const noop = () => {};
const NAMES = ["First example", "Second example", "Third example", "Fourth example", "Fifth example"];

/** Rows to show: the template's own examples, else invented from the field types. */
function sampleRows(m: Module): RecordData[] {
  if (m.examples?.length) return m.examples.map((e, i) => ({ path: String(i), title: e.title, module: m.id, values: e.values, body: null, updated: 0, excerpt: "" }));
  return NAMES.slice(0, 5).map((title, i) => {
    const values: Record<string, any> = {};
    let dates = 0;
    for (const f of m.fields) {
      const opts = (f.options ?? []).map((o) => o.value as string);
      switch (f.type) {
        case "status": case "select": if (opts.length) values[f.key] = opts[i % opts.length]; break;
        case "multi_select": if (opts.length) values[f.key] = [opts[i % opts.length], opts[(i + 1) % opts.length]].filter((x, j, a) => a.indexOf(x) === j); break;
        case "number": values[f.key] = /%/.test(f.name) ? [20, 45, 70, 100, 10][i] : [12, 40, 8, 25, 60][i]; break;
        case "date": values[f.key] = addDays(today(), i * 3 - 1 + dates++ * 6); break;
        case "checkbox": values[f.key] = i % 2 === 0; break;
        case "rating": values[f.key] = [3, 5, 4, 2, 4][i]; break;
        case "text": values[f.key] = ["A short note", "Waiting on a reply", "Ready to start", "Needs a second look", "Done last week"][i]; break;
        case "relation": if (i < 2) values[f.key] = ["[[Another page]]"]; break;
      }
    }
    return { path: String(i), title, module: m.id, values, body: null, updated: 0, excerpt: "" };
  });
}

export function CollectionPreview(p: { mod: Module; focus?: "basics" | "fields" | "views" | "template"; viewIndex?: number }) {
  // fields that are new have no key yet; use the name so they still show
  const m = createMemo<Module>(() => ({ ...p.mod, fields: p.mod.fields.map((f) => ({ ...f, key: f.key || f.name })) }));
  const rows = createMemo(() => sampleRows(m()));
  const views = createMemo<View[]>(() => (m().views.length ? m().views : [{ id: "", name: "Table", type: "table", fields: [], filters: [] }]));
  const [pick, setPick] = createSignal(0);
  const vi = () => Math.min(p.viewIndex ?? pick(), views().length - 1);
  const view = () => views()[vi()];
  return (
    <aside class="cp">
      <div class="cp-k">Preview</div>
      <div class="cp-card">
        <div class="cp-side"><span class="cp-dot" style={{ background: m().color }} /><span class="cp-ic"><Ico v={m().icon} /></span><span>{m().name || "Untitled"}</span></div>
        <div class="cp-title">{m().name || "Untitled"}</div>
        <Counts items={[[rows().length, "record|records"], [m().fields.length, "field|fields"]]} />
        <Show when={m().description}><div class="cp-desc">{m().description}</div></Show>

        <Show when={p.focus !== "template"} fallback={
          <>
            <div class="cp-rec">{rows()[0]?.title}</div>
            <div class="cp-props">
              <For each={m().fields.slice(0, 6)}>{(f) => <div><span>{f.name}</span><span><FieldValue field={f} value={rows()[0]?.values[f.key]} /></span></div>}</For>
            </div>
            <div class="cp-md rd-body" innerHTML={renderMarkdown((m().template || "").replace(/\{\{date\}\}/g, today()).replace(/\{\{weekday\}\}/g, "Today")) || "<p class='faint'>Empty notes</p>"} />
          </>
        }>
          <div class="cp-views">
            <For each={views()}>{(v, i) => <button class={vi() === i() ? "on" : ""} onClick={() => setPick(i())}><G c={VIEW_ICON[v.type] ?? "☰"} /> {v.name}</button>}</For>
          </div>

          <ViewBody m={m()} view={view()} rows={rows()} />
        </Show>
      </div>
      <div class="cp-k">Fields</div>
      <div class="cp-fields"><For each={m().fields}>{(f) => <span>{f.name}</span>}</For></div>
    </aside>
  );
}

/** One view drawn with example rows: a table, a board of cards or a gallery. */
export function ViewBody(p: { m: Module; view: View; rows: RecordData[] }) {
  const m = () => p.m, rows = () => p.rows, view = () => p.view;
  const cols = () => {
    const keys = view().fields?.length ? view().fields : m().fields.map((f) => f.key);
    return keys.map((k) => m().fields.find((f) => f.key === k)).filter((f): f is Field => !!f && f.key !== view().groupBy).slice(0, 5);
  };
  const groupField = () => m().fields.find((f) => f.key === view().groupBy);
  const boardCols = () => {
    const g = groupField();
    if (!g || !isChoice(g)) return [] as { value: string; color?: string; items: RecordData[] }[];
    return (g.options ?? []).map((o) => ({ value: o.value as string, color: o.color, items: rows().filter((r) => { const v = r.values[g.key]; return (Array.isArray(v) ? v[0] : v) === o.value; }) }));
  };
  return (
    <>
          <Show when={view().type === "table"}>
        <div class="cp-table">
          <table class="tbl">
            <thead><tr><th class="tcol">Name</th><For each={cols()}>{(f) => <th>{f.name}</th>}</For></tr></thead>
            <tbody>
              <For each={groupField() ? rowGroups(m(), view(), rows()).filter((g) => g.items.length) : [{ label: "", items: rows() }]}>
                {(g) => (
                  <>
                    <Show when={g.label}><tr class="tgroup"><td class="tcol" colspan={cols().length + 1}><b>{g.label}</b></td></tr></Show>
                    <For each={g.items}>{(r) => <tr><td class="tcol"><b>{r.title}</b></td><For each={cols()}>{(f) => <td><FieldValue field={f} value={r.values[f.key]} /></td>}</For></tr>}</For>
                  </>
                )}
              </For>
              <Show when={Object.keys(view().totals ?? {}).some((k) => cols().some((c) => c.key === k))}>
                <tr class="ttot">
                  <td class="tcol">Total</td>
                  <For each={cols()}>{(f) => { const how = view().totals?.[f.key]; return <td class="tot">{how ? <><span class="tot-k">{totalLabel(how)}</span> {fmtTotal(total(rows(), f.key, how), how)}</> : ""}</td>; }}</For>
                </tr>
              </Show>
            </tbody>
          </table>
        </div>
      </Show>

      <Show when={view().type === "board"}>
        <Show when={boardCols().length} fallback={<div class="cp-note faint">Pick a Status or Select field to group this board by.</div>}>
          <div class="cp-board">
            <For each={boardCols()}>
              {(c) => (
                <div class="cp-col">
                  <div class="cp-colh"><span class="cp-dot" style={{ background: c.color }} />{c.value}<span class="faint">{c.items.length}</span></div>
                  <For each={c.items}>
                    {(r) => (
                      <div class="cp-bcard"><b>{r.title}</b>
                        <For each={cols().slice(0, 2)}>{(f) => <Show when={r.values[f.key] != null}><span class="cp-bf"><CardField field={f} value={r.values[f.key]} /></span></Show>}</For>
                      </div>
                    )}
                  </For>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>

      <Show when={view().type === "gallery"}>
        <div class="cp-gal">
          <For each={rows().slice(0, 4)}>
            {(r) => (
              <div class="cp-gcard">
                <div class="cp-cover"><Ico v={m().icon} /></div>
                <b>{r.title}</b>
                <For each={cols().slice(0, 2)}>{(f) => <Show when={r.values[f.key] != null}><span class="cp-bf"><CardField field={f} value={r.values[f.key]} /></span></Show>}</For>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={view().type === "list"}><div class="cp-flat"><ListView module={m()} view={view()} records={rows()} open={noop} /></div></Show>
      <Show when={view().type === "calendar"}><div class="cp-flat"><CalendarView module={m()} view={view()} records={rows()} open={noop} /></div></Show>
      <Show when={view().type === "timeline"}><div class="cp-flat"><TimelineView module={m()} view={view()} records={rows()} open={noop} /></div></Show>
      <Show when={view().type === "chart"}><div class="cp-flat"><ChartView module={m()} view={view()} records={rows()} open={noop} /></div></Show>
    </>
  );
}
