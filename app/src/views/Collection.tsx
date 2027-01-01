// A collection (Books, Projects…): tabs for its views (table, board, gallery)
// and a side panel to edit one record. Everything here is driven by the
// collection's manifest, so new fields and views appear without code.
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { Counts } from "../components/Counts";
import { Ico } from "../components/Icon";
import { api, type Field, type Module, type RecordData, type TotalKind, type View } from "../lib/api";
import { applyView, coverFieldOf, fieldOf, fmtTotal, FOLDER_KEY, folderOf, groups, imageSrc, isChoice, showsImage, numericField, rowGroups, total, totalLabel, TOTALS, valueOf, viewFields } from "../lib/collections";
import { relative, ymd } from "../lib/dates";
import { bump, dataVersion, externalChange, fail, followLink, guardLeaving, mayLeave, commitFocused, openCollection, route, setBuilderFor, setRoute, toast } from "../lib/store";
import { editLog } from "../lib/edits";
import { CardField, FieldEditor, Pill } from "../components/Fields";
import { RecordCover } from "../components/RecordCover";
import Editor from "../components/Editor";
import { CalendarView, ChartView, ListView, TimelineView } from "./CollectionViews";
import { openMenu } from "../components/ui";
import { ask, askText } from "../components/Dialog";
import { confirmDiscard } from "../lib/discard";
import { ViewEditor } from "./Builder";
import { startPointerDrag } from "../lib/drag";
import LookupDialog, { BulkFillDialog, providerName } from "../components/Lookup";
import { G } from "../components/Icon";
import { OpenModeSwitch, openMode, OverlayBackdrop, useOverlay } from "../lib/openMode";

export default function Collection() {
  const id = () => route().module ?? "";
  const [mod, { mutate: setMod, refetch: refetchMod }] = createResource(() => [id(), dataVersion()] as const, async ([m]) => (await api.modules()).find((x) => x.id === m) ?? null);
  // Records live in a store that is updated in place: a row keeps its elements (and the pointer
  // stays on the button you are clicking) while values change underneath it.
  const [list, setList] = createStore<RecordData[]>([]);
  const [ready, setReady] = createSignal(false);
  /** Edits shown but not yet confirmed on disk, per record path. A refresh that arrives meanwhile must not undo them. */
  const overlay = new Map<string, Record<string, any>>();
  createResource(() => [id(), dataVersion()] as const, async ([m]) => {
    const rs = await api.records(m);
    if (m !== id()) return 0; // the collection changed while this was loading
    setList(reconcile(rs.map((r) => (overlay.has(r.path) ? { ...r, values: { ...r.values, ...overlay.get(r.path) } } : r)), { key: "path", merge: true }));
    setReady(true);
    return rs.length;
  });
  createEffect(on(id, () => { setReady(false); setList([]); overlay.clear(); failed.clear(); }, { defer: true }));
  const records = () => (ready() ? list : undefined);
  const [search, setSearch] = createSignal("");
  /** Folders inside this collection (empty ones too) and the one the Shelf is showing. */
  const [folders] = createResource(() => [id(), dataVersion()] as const, ([m]) => api.recordFolders(m).catch(() => [] as string[]));
  const [shelfFolder, setShelfFolder] = createSignal("");
  createEffect(on(id, () => setShelfFolder(""), { defer: true }));
  // a folder that was renamed or deleted elsewhere: show the top level (but trust a folder just made while the list refreshes)
  const curFolder = () => { const f = folders(); return !shelfFolder() || folders.loading || !f || f.includes(shelfFolder()) ? shelfFolder() : ""; };
  const [editingView, setEditingView] = createSignal<View | null>(null);
  const view = createMemo(() => mod()?.views.find((v) => v.id === route().viewId) ?? mod()?.views[0]);
  const shown = createMemo(() => (mod() ? applyView(mod()!, view(), records() ?? [], search()) : []));

  const saveModule = async (m: Module) => {
    setMod(m); // optimistic
    try { setMod(await api.moduleSave(m)); bump(); } catch (e) { fail(e); refetchMod(); }
  };
  const saveView = (v: View) => {
    const m = mod()!;
    saveModule({ ...m, views: m.views.map((x) => (x.id === v.id ? v : x)) });
  };
  const addView = (type: View["type"]) => {
    const m = mod()!;
    const choice = m.fields.find((f) => f.type === "status") ?? m.fields.find(isChoice);
    const cover = m.fields.find((f) => f.type === "url");
    const dates = m.fields.filter((f) => f.type === "date");
    const v: View = {
      id: "", name: VIEW_NAMES[type] ?? "Table", type, fields: [], filters: [],
      groupBy: type === "board" || type === "chart" ? choice?.key : undefined, cover: type === "gallery" ? cover?.key : undefined,
      dateField: type === "calendar" || type === "timeline" ? dates[0]?.key : undefined,
      endField: type === "timeline" ? dates[1]?.key : undefined,
      chart: type === "chart" ? "bars" : undefined,
    };
    if ((type === "calendar" || type === "timeline") && !dates.length) return toast("This view needs a Date field. Add one in the builder first.");
    if (type === "chart" && !m.fields.length) return toast("Add a field to chart by first.");
    if (type === "chart" && !v.groupBy) v.groupBy = m.fields[0].key;
    if (type === "board" && !choice) return toast("A board needs a Status or Select field to make columns. Add one in the builder first.");
    saveModule({ ...m, views: [...m.views, v] }).then(() => {
      const nv = mod()?.views[mod()!.views.length - 1];
      if (nv) setRoute({ ...route(), viewId: nv.id });
    });
  };

  /** Update one value: shown at once; saved a moment later, with every change since, in order. */
  const dirty = new Set<string>();
  /** Records whose last save failed: the edit stays in `overlay` and goes again with the next save. */
  const failed = new Set<string>();
  const retrying = new Set<string>();
  const edits = editLog();
  let flushTimer: number | undefined, running: Promise<void> | undefined;
  const run = async () => {
    let wrote = false;
    while (dirty.size) {
      const path = dirty.values().next().value as string;
      dirty.delete(path);
      const waiting = overlay.get(path) ?? {};
      if (edits.prune(path, waiting)) wrote = true; // refresh, to show the newer value
      const patch = { ...waiting };
      if (!Object.keys(patch).length) { overlay.delete(path); continue; }
      try {
        const r = list.find((x) => x.path === path);
        if (!r) throw "A record was moved or deleted before your edit to it could be saved.";
        if (retrying.delete(path)) await api.recordKeepVersion(path);
        // only what was edited here: everything else (the title too) stays as it is on disk
        await api.recordSave({ ...r, title: "", values: patch, body: null });
        wrote = true;
      } catch (e) { failed.add(path); fail(e); continue; }
      // forget what was just saved, but keep anything changed again while saving
      const now = overlay.get(path) ?? {};
      for (const k of Object.keys(patch)) if (now[k] === patch[k]) delete now[k];
      if (Object.keys(now).length) overlay.set(path, now); else overlay.delete(path);
    }
    if (wrote) bump();
  };
  const flush = (): Promise<void> => {
    clearTimeout(flushTimer);
    if (running) return running.then(() => (dirty.size ? flush() : undefined));
    for (const path of failed) { dirty.add(path); retrying.add(path); }
    failed.clear();
    running = run().finally(() => { running = undefined; });
    return running;
  };
  guardLeaving({
    blocks: (next) => (next.view !== "collection" || next.module !== id()) && (dirty.size > 0 || failed.size > 0 || !!running),
    leave: async () => {
      await flush();
      if (!failed.size) return true;
      if (!(await confirmDiscard())) return false;
      failed.clear(); dirty.clear(); overlay.clear(); bump();
      return true;
    },
  });
  const setValue = (r: RecordData, key: string, value: any) => {
    overlay.set(r.path, { ...overlay.get(r.path), [key]: value });
    edits.typed(r.path, key);
    dirty.add(r.path);
    setList((x) => x.path === r.path, "values", key, value);
    clearTimeout(flushTimer);
    flushTimer = window.setTimeout(flush, 250);
  };
  // leaving the collection, or opening a record, must not lose edits still waiting
  onCleanup(() => { void flush(); });
  const create = async (title: string, values: Record<string, any> = {}, folder = "") => {
    try {
      const r = await api.recordCreate(id(), title, values, folder);
      bump();
      return r;
    } catch (e) { fail(e); }
  };
  const openRecord = (path: string) => { void flush(); setRoute({ ...route(), record: path }); };
  const [bulk, setBulk] = createSignal(false);
  const [looking, setLooking] = createSignal<{ record?: RecordData } | null>(null);
  /** "New": with a lookup source, search the catalogue first. */
  const addNew = async () => {
    if (mod()?.lookup) return setLooking({});
    const r = await create("", {}, view()?.type === "gallery" ? curFolder() : "");
    if (r) openRecord(r.path);
  };

  return (
    <section class="view coll" style={{ "max-width": "none" }}>
      <Show when={mod()} fallback={<div class="empty" style={{ padding: "60px" }}>{mod.loading ? "" : "This collection no longer exists."}</div>}>
        {(m) => (
          <>
            <div class="top">
              <div>
                <h1><span class="coll-icon" style={{ background: `color-mix(in srgb, ${m().color || "var(--data, var(--accent))"} 18%, transparent)` }}><Ico v={m().icon} /></span>{m().name}</h1>
                <Counts title={m().description || `${m().folder}/`} items={[[m().count ?? 0, "record|records"], [m().fields.length, "field|fields"]]} />
              </div>
              <div class="acts">
                <Show when={m().lookup}><button class="btn" onClick={() => setBulk(true)} title={`Look up every record and fill its empty fields from ${providerName(m().lookup!.provider)?.source}`}><G c="⟳" /> Fill missing details</button></Show>
                <button class="btn" onClick={() => setBuilderFor(m().id)}><G c="⚙" /> Edit collection</button>
                <button class="btn pri" onClick={addNew}>{m().lookup ? "＋ Add with lookup" : "＋ New"}</button>
              </div>
            </div>

            <div class="view-bar">
              <div class="view-tabs">
                <For each={m().views}>
                  {(v) => (
                    <button class={view()?.id === v.id ? "on" : ""} onClick={() => setRoute({ ...route(), viewId: v.id })}
                      onDblClick={() => setEditingView(v)}
                      onContextMenu={(e) => openMenu(e, [
                        { label: "Edit view…", icon: "⚙", action: () => setEditingView(v) },
                        { label: "Duplicate", icon: "⧉", action: () => saveModule({ ...m(), views: [...m().views, { ...v, id: "", name: `${v.name} copy` }] }) },
                        ...(m().views.length > 1 ? [{ label: "Delete view", icon: "🗑", danger: true, action: () => saveModule({ ...m(), views: m().views.filter((x) => x.id !== v.id) }) }] : []),
                      ])}>
                      {VIEW_ICONS[v.type] ?? "☰"} {v.name}
                    </button>
                  )}
                </For>
                <button class="add" onClick={(e) => openMenu(e, [
                  { label: "Table", icon: "☰", action: () => addView("table") },
                  { label: "Board", icon: "▥", action: () => addView("board") },
                  { label: "Gallery", icon: "▦", action: () => addView("gallery") },
                  { label: "List", icon: "≡", action: () => addView("list") },
                  { label: "Calendar", icon: "▣", action: () => addView("calendar") },
                  { label: "Timeline", icon: "▭", action: () => addView("timeline") },
                  { label: "Chart", icon: "◔", action: () => addView("chart") },
                ])}><G c="＋" /> View</button>
              </div>
              <input class="input" style={{ width: "220px" }} placeholder="⌕ Search…" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
              <Show when={view()}><button class="btn" onClick={() => setEditingView(view()!)} title="Sort, filter, group and choose fields"><G c="⚙" /> View</button></Show>
            </div>
            <Show when={view()?.filters.length || view()?.sortBy}>
              <div class="view-chips">
                <Show when={view()!.sortBy}><span class="chip">↕ {fieldOf(m(), view()!.sortBy)?.name ?? view()!.sortBy} {view()!.sortDesc ? "↓" : "↑"}</span></Show>
                <For each={view()!.filters}>{(f) => <span class="chip">⏚ {fieldOf(m(), f.field)?.name} {f.op.replace("_", " ")} {f.op.includes("empty") ? "" : String(f.value ?? "")}</span>}</For>
                <span class="faint">{shown().length} of {records()?.length ?? 0}</span>
              </div>
            </Show>

            <Show when={(records()?.length ?? 0) > 0} fallback={
              <div class="coll-empty">
                <div style={{ "font-size": "40px" }}><Ico v={m().icon} /></div>
                <h3>No {m().name.toLowerCase()} yet</h3>
                <p>Each one becomes a Markdown file in <code>{m().folder}/</code>, with its fields at the top.</p>
                <button class="btn pri" onClick={addNew}><G c="＋" /> Add the first one</button>
              </div>
            }>
              <Show when={view()?.type === "board"}><Board module={m()} view={view()!} records={shown()} setValue={setValue} create={create} open={openRecord} /></Show>
              <Show when={view()?.type === "gallery"}><Gallery module={m()} view={view()!} records={shown()} open={openRecord} onSave={saveView} folders={folders() ?? []} folder={curFolder()} setFolder={setShelfFolder} searching={!!search().trim()} /></Show>
              <Show when={view()?.type === "list"}><ListView module={m()} view={view()!} records={shown()} open={openRecord} /></Show>
              <Show when={view()?.type === "calendar"}><CalendarView module={m()} view={view()!} records={shown()} open={openRecord} create={create} /></Show>
              <Show when={view()?.type === "timeline"}><TimelineView module={m()} view={view()!} records={shown()} open={openRecord} /></Show>
              <Show when={view()?.type === "chart"}><ChartView module={m()} view={view()!} records={shown()} open={openRecord} /></Show>
              <Show when={!view() || view()!.type === "table"}><Table module={m()} view={view()} records={shown()} setValue={setValue} create={create} open={openRecord} saveView={saveView} /></Show>
            </Show>

            <Show when={route().record}>
              {(p) => <RecordPanel module={m()} path={p()} onClose={() => setRoute({ ...route(), record: undefined })} onLookup={(r) => setLooking({ record: r })} />}
            </Show>
            <Show when={bulk()}><BulkFillDialog module={m()} onClose={() => setBulk(false)} /></Show>
            <Show when={looking()}>
              {(l) => <LookupDialog module={m()} record={l().record} onClose={() => setLooking(null)} onDone={(path) => { setLooking(null); openRecord(path); }} />}
            </Show>
            <Show when={editingView()}>
              {(v) => <ViewEditor module={m()} view={v()} onClose={() => setEditingView(null)} onSave={(nv) => { saveView(nv); setEditingView(null); }} />}
            </Show>
          </>
        )}
      </Show>
    </section>
  );
}

// ---------- table ----------
function Table(p: {
  module: Module; view?: View; records: RecordData[]; open: (path: string) => void; saveView: (v: View) => void;
  setValue: (r: RecordData, k: string, v: any) => void; create: (t: string) => Promise<RecordData | undefined>;
}) {
  const [draft, setDraft] = createSignal("");
  const cols = () => viewFields(p.module, p.view);
  const sortBy = (key: string) => {
    if (!p.view) return;
    const desc = p.view.sortBy === key ? !p.view.sortDesc : false;
    p.saveView({ ...p.view, sortBy: key, sortDesc: desc });
  };
  const arrow = (key: string) => (p.view?.sortBy === key ? (p.view.sortDesc ? " ↓" : " ↑") : "");
  const totals = () => p.view?.totals ?? {};
  const hasTotals = () => Object.keys(totals()).length > 0;
  // empty groups are left out of tables (boards keep their empty columns to drop into)
  const grouped = () => (p.view?.groupBy && fieldOf(p.module, p.view.groupBy) ? rowGroups(p.module, p.view, p.records).filter((g) => g.items.length) : null);
  // click a footer cell to choose how that column adds up
  const totalMenu = (e: MouseEvent, f: Field) => {
    if (!p.view) return;
    const set = (how: TotalKind | null) => {
      const t = { ...totals() };
      if (how) t[f.key] = how; else delete t[f.key];
      p.saveView({ ...p.view!, totals: t });
    };
    openMenu(e, [
      ...TOTALS.filter((t) => t.numeric ? numericField(f) : true).map((t) => ({ label: t.label, icon: totals()[f.key] === t.id ? "✓" : " ", action: () => set(t.id) })),
      { sep: true, label: "" },
      { label: "No total", icon: totals()[f.key] ? " " : "✓", action: () => set(null) },
    ]);
  };
  const Row = (r: RecordData) => (
    <tr>
      <td class="tcol"><a role="button" tabindex="0" onClick={() => p.open(r.path)}>{r.title}</a></td>
      <For each={cols()}>{(f) => <td class={`t-${f.type}`}><Show when={f.key !== FOLDER_KEY} fallback={<span class="faint" title="Move records between folders in the Shelf view, or from a record's panel">{folderOf(r).split("/").join(" › ") || "—"}</span>}><FieldEditor compact field={f} value={valueOf(r, f.key)} onChange={(v) => p.setValue(r, f.key, v)} /></Show></td>}</For>
    </tr>
  );
  const TotalsRow = (tp: { records: RecordData[]; label: string; cls: string }) => (
    <tr class={tp.cls}>
      <td class="tcol">{tp.label} <span class="faint">{tp.records.length}</span></td>
      <For each={cols()}>
        {(f) => {
          const how = () => totals()[f.key];
          return (
            <td class={`t-${f.type} tot`} title={p.view && f.key !== FOLDER_KEY ? "Click to choose a total for this column" : ""} onClick={(e) => f.key !== FOLDER_KEY && totalMenu(e, f)}>
              <Show when={how()} fallback={<Show when={f.key !== FOLDER_KEY}><span class="tot-add">+</span></Show>}>
                <span class="tot-k">{totalLabel(how()!)}</span> {fmtTotal(total(tp.records, f.key, how()!), how()!)}
              </Show>
            </td>
          );
        }}
      </For>
    </tr>
  );
  return (
    <div class="tbl-wrap card">
      <table class="tbl">
        <thead>
          <tr>
            <th class="tcol" onClick={() => sortBy("title")}>Name{arrow("title")}</th>
            <For each={cols()}>{(f) => <th onClick={() => sortBy(f.key)} class={`t-${f.type}`}>{f.name}{arrow(f.key)}</th>}</For>
          </tr>
        </thead>
        <tbody>
          <Show when={grouped()} fallback={<For each={p.records}>{Row}</For>}>
            <For each={grouped()!}>
              {(g) => (
                <>
                  <tr class="tgroup"><td class="tcol" colspan={cols().length + 1}>
                    <Show when={g.color} fallback={<b>{g.label}</b>}><Pill color={g.color!}>{g.label}</Pill></Show>
                    <span class="faint"> {g.items.length}</span>
                  </td></tr>
                  <For each={g.items}>{Row}</For>
                  <Show when={hasTotals()}><TotalsRow records={g.items} label="Subtotal" cls="tsub" /></Show>
                </>
              )}
            </For>
          </Show>
          <tr class="add-row">
            <td colspan={cols().length + 1}>
              <input class="tag-input" style={{ width: "100%" }} data-unsent="" placeholder="＋ New — type a name and press Enter" value={draft()}
                onInput={(e) => setDraft(e.currentTarget.value)}
                onKeyDown={async (e) => { if (e.key === "Enter" && draft().trim()) { await p.create(draft().trim()); setDraft(""); } }} />
            </td>
          </tr>
        </tbody>
        {/* grouped tables total each group instead (a sum across income and expenses means nothing) */}
        <Show when={p.view && !grouped()}>
          <tfoot><TotalsRow records={p.records} label="Total" cls="ttot" /></tfoot>
        </Show>
      </table>
    </div>
  );
}

// ---------- board ----------
function Board(p: {
  module: Module; view: View; records: RecordData[]; open: (path: string) => void;
  setValue: (r: RecordData, k: string, v: any) => void; create: (t: string, v?: Record<string, any>) => Promise<RecordData | undefined>;
}) {
  const [over, setOver] = createSignal<string | null>(null);
  const field = () => fieldOf(p.module, p.view.groupBy);
  const shownFields = () => viewFields(p.module, p.view).filter((f) => f.key !== p.view.groupBy).slice(0, 4);
  return (
    <Show when={field()} fallback={<div class="empty">This board groups by a field that no longer exists. Edit the view to pick another.</div>}>
      <div class="board">
        <For each={groups(p.module, p.view, p.records)}>
          {(col) => {
            const key = col.value ?? "__none";
            return (
              <div class={`bcol ${over() === key ? "over" : ""}`} data-drop={key}>
                <div class="bcol-h">
                  <Show when={col.value} fallback={<span class="faint">No {field()!.name.toLowerCase()}</span>}><Pill color={col.color}>{col.value}</Pill></Show>
                  <span class="faint">{col.items.length}</span>
                  <For each={Object.entries(p.view.totals ?? {})}>
                    {([k, how]) => <Show when={total(col.items, k, how) != null && col.items.length}><span class="bcol-tot" title={`${totalLabel(how)} of ${fieldOf(p.module, k)?.name}`}>{totalLabel(how)} {fmtTotal(total(col.items, k, how), how)}</span></Show>}
                  </For>
                </div>
                <For each={col.items}>
                  {(r) => (
                    <div class="bcard" role="button" tabindex="0"
                      onPointerDown={(e) => startPointerDrag(e, {
                        onOver: setOver,
                        onDrop: (target) => {
                          const c = groups(p.module, p.view, p.records).find((g) => (g.value ?? "__none") === target);
                          if (!c || c.value === (Array.isArray(valueOf(r, field()!.key)) ? valueOf(r, field()!.key)[0] : valueOf(r, field()!.key) ?? null)) return;
                          p.setValue(r, field()!.key, field()!.type === "multi_select" ? (c.value ? [c.value] : []) : c.value);
                        },
                      })}
                      onClick={() => p.open(r.path)}>
                      <b>{r.title}</b>
                      <For each={shownFields()}>{(f) => <Show when={valueOf(r, f.key) != null && valueOf(r, f.key) !== ""}><div class="bfield"><CardField field={f} value={valueOf(r, f.key)} /></div></Show>}</For>
                    </div>
                  )}
                </For>
                <button class="badd" onClick={async () => {
                  const r = await p.create("", col.value ? { [field()!.key]: field()!.type === "multi_select" ? [col.value] : col.value } : {});
                  if (r) p.open(r.path);
                }}><G c="＋" /> New</button>
              </div>
            );
          }}
        </For>
      </div>
    </Show>
  );
}

// ---------- gallery ----------
/** Card sizes in grid cells: [columns, rows]. Rows are 100px. */
const CARD_DEFAULT: [number, number] = [1, 3];
const CARD_PRESETS: { label: string; size: [number, number] }[] = [
  { label: "Small", size: [1, 2] },
  { label: "Medium", size: [1, 3] },
  { label: "Large", size: [2, 4] },
  { label: "Wide", size: [2, 3] },
  { label: "Tall", size: [1, 5] },
  { label: "Banner", size: [4, 2] },
];
const clampSize = (w: number, h: number): [number, number] => [Math.max(1, Math.min(4, w)), Math.max(2, Math.min(5, h))];

/** One path segment's display name: "Fiction/Fantasy" → "Fantasy". */
const leaf = (f: string) => f.split("/").pop() ?? f;
const parentOf = (f: string) => f.split("/").slice(0, -1).join("/");

function Gallery(p: {
  module: Module; view: View; records: RecordData[]; open: (path: string) => void; onSave: (v: View) => void;
  folders: string[]; folder: string; setFolder: (f: string) => void; searching: boolean;
}) {
  // ---- folders ----
  /** While searching, every folder is searched at once and cards show where they live. */
  const flat = () => p.searching;
  const subfolders = () => p.folders.filter((f) => parentOf(f) === p.folder);
  const here = () => (flat() ? p.records : p.records.filter((r) => folderOf(r) === p.folder));
  const inside = (f: string) => p.records.filter((r) => folderOf(r) === f || folderOf(r).startsWith(`${f}/`));
  const covers = (f: string) => inside(f).map((r) => (p.view.cover ? valueOf(r, p.view.cover) : null)).filter((c) => showsImage(fieldOf(p.module, p.view.cover), c)).slice(0, 4) as string[];
  const [dropOn, setDropOn] = createSignal<string | null>(null);
  /** Do something, refresh, then optionally navigate (the callback `what` returns runs after the refresh starts). */
  const run = async (what: () => Promise<void | (() => void)>) => { try { const after = await what(); bump(); if (typeof after === "function") after(); } catch (e) { fail(e); } };
  /** A move or rename changes paths. What's typed is saved first, and an open record under `under`
   *  is closed for the move, then opened again where it went. */
  const relocate = async (under: string, what: () => Promise<{ now: (path: string) => string; after?: () => void }>) => {
    commitFocused();
    if (!(await mayLeave())) return;
    const open = route().record;
    const hit = !!open && (open === under || open.startsWith(`${under}/`));
    if (hit) setRoute({ ...route(), record: undefined });
    try {
      const done = await what();
      bump();
      done.after?.();
      if (hit) setRoute({ ...route(), record: done.now(open!) });
    } catch (e) { fail(e); if (hit) setRoute({ ...route(), record: open }); }
  };
  const dir = (f: string) => (f ? `${p.module.folder}/${f}` : p.module.folder);
  /** The folder being shown goes with `f` to `to`. */
  const showFolderAt = (f: string, to: string) => (p.folder === f || p.folder.startsWith(`${f}/`) ? () => p.setFolder(to + p.folder.slice(f.length)) : undefined);
  const moveRecord = (path: string, to: string) => relocate(path, async () => {
    const moved = await api.recordMove(path, to);
    return { now: () => moved.path };
  });
  const moveFolder = (f: string, into: string) => relocate(dir(f), async () => {
    const n = await api.recordFolderMove(p.module.id, f, into);
    return { now: (path) => dir(n) + path.slice(dir(f).length), after: showFolderAt(f, n) };
  });
  const newFolder = async (parent = p.folder) => {
    const name = await askText({ title: parent ? `New folder in ${leaf(parent)}` : "New folder", placeholder: "Folder name", ok: "Create" });
    if (!name?.trim()) return;
    run(async () => { await api.recordFolderCreate(p.module.id, parent ? `${parent}/${name.trim()}` : name.trim()); });
  };
  const renameFolder = async (f: string) => {
    const name = await askText({ title: "Rename folder", value: leaf(f), ok: "Rename" });
    if (!name?.trim() || name.trim() === leaf(f)) return;
    relocate(dir(f), async () => {
      const n = await api.recordFolderRename(p.module.id, f, name.trim());
      return { now: (path) => dir(n) + path.slice(dir(f).length), after: showFolderAt(f, n) };
    });
  };
  const deleteFolder = async (f: string) => {
    const n = inside(f).length;
    if (!(await ask({ title: `Delete the folder “${leaf(f)}”?`, message: `${n ? `Its ${n} ${n === 1 ? "record moves" : "records move"} up one level. ` : ""}Nothing else is deleted.`, ok: "Delete folder", danger: true }))) return;
    relocate(dir(f), async () => {
      await api.recordFolderDelete(p.module.id, f);
      const inView = p.folder === f || p.folder.startsWith(`${f}/`);
      return { now: (path) => dir(parentOf(f)) + path.slice(dir(f).length), after: inView ? () => p.setFolder(parentOf(f)) : undefined };
    });
  };
  const moveMenu = (x: number, y: number, path: string) => setTimeout(() => openMenu(new MouseEvent("contextmenu", { clientX: x, clientY: y }), [
    ...(folderOf({ path } as RecordData) !== "" ? [{ label: "Top level", icon: "⌂", action: () => moveRecord(path, "") }] : []),
    ...p.folders.filter((f) => f !== folderOf({ path } as RecordData)).map((f) => ({ label: "  ".repeat(f.split("/").length - 1) + leaf(f), icon: "📁", action: () => moveRecord(path, f) })),
    { sep: true, label: "" },
    { label: "New folder…", icon: "＋", action: async () => {
      const name = await askText({ title: "New folder", placeholder: "Folder name", ok: "Create and move" });
      if (!name?.trim()) return;
      relocate(path, async () => {
        const moved = await api.recordMove(path, await api.recordFolderCreate(p.module.id, name.trim()));
        return { now: () => moved.path };
      });
    } },
  ]), 0);
  const dragCard = (e: PointerEvent, kind: "r" | "f", key: string) => startPointerDrag(e, {
    onOver: (t) => setDropOn(t),
    onDrop: (t) => {
      if (!t.startsWith("f:")) return;
      const to = t.slice(2);
      if (kind === "r") { if (to !== p.folder || flat()) moveRecord(key, to); } else if (to !== key && to !== parentOf(key)) moveFolder(key, to);
    },
  });
  const folderMenu = (e: MouseEvent, f: string) => openMenu(e, [
    { label: "Open", icon: "📂", action: () => p.setFolder(f) },
    { label: "Rename…", icon: "✎", action: () => renameFolder(f) },
    { label: "New folder inside…", icon: "＋", action: () => newFolder(f) },
    { label: "Move to…", icon: "→", action: () => setTimeout(() => openMenu(new MouseEvent("contextmenu", { clientX: e.clientX, clientY: e.clientY }), [
      ...(parentOf(f) !== "" ? [{ label: "Top level", icon: "⌂", action: () => moveFolder(f, "") }] : []),
      ...p.folders.filter((x) => x !== f && !x.startsWith(`${f}/`) && x !== parentOf(f)).map((x) => ({ label: "  ".repeat(x.split("/").length - 1) + leaf(x), icon: "📁", action: () => moveFolder(f, x) })),
    ]), 0) },
    { sep: true, label: "" },
    { label: "Delete folder…", icon: "🗑", danger: true, action: () => deleteFolder(f) },
  ]);
  const crumbs = () => p.folder.split("/").filter(Boolean).map((name, i, a) => ({ name, path: a.slice(0, i + 1).join("/") }));

  const shownFields = () => viewFields(p.module, p.view).filter((f) => f.key !== p.view.cover).slice(0, 4);
  // live size while dragging a corner: [path, w, h]
  const [live, setLive] = createSignal<[string, number, number] | null>(null);
  let grid!: HTMLDivElement;
  const sizeOf = (path: string): [number, number] => {
    const l = live();
    if (l && l[0] === path) return [l[1], l[2]];
    return p.view.sizes?.[path] ?? CARD_DEFAULT;
  };
  const setSize = (path: string, size: [number, number] | null) => {
    const sizes = { ...(p.view.sizes ?? {}) };
    if (!size || (size[0] === CARD_DEFAULT[0] && size[1] === CARD_DEFAULT[1])) delete sizes[path];
    else sizes[path] = size;
    p.onSave({ ...p.view, sizes });
  };
  const startResize = (e: PointerEvent, path: string) => {
    e.preventDefault();
    e.stopPropagation();
    const cs = getComputedStyle(grid);
    const cols = cs.gridTemplateColumns.split(" ").length;
    const gap = parseFloat(cs.columnGap) || 14;
    const colW = (grid.clientWidth - gap * (cols - 1)) / cols;
    const rowH = 100 + (parseFloat(cs.rowGap) || 14);
    const [w0, h0] = sizeOf(path);
    const x0 = e.clientX, y0 = e.clientY;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const [w, h] = clampSize(w0 + Math.round((ev.clientX - x0) / (colW + gap)), h0 + Math.round((ev.clientY - y0) / rowH));
      setLive([path, Math.min(w, cols), h]);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      const l = live();
      setLive(null);
      if (l) setSize(path, [l[1], l[2]]);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const menu = (e: MouseEvent, path: string) => {
    const cur = sizeOf(path);
    openMenu(e, [
      { label: "Move to folder…", icon: "📁", action: () => moveMenu(e.clientX, e.clientY, path) },
      { sep: true, label: "" },
      ...CARD_PRESETS.map((x) => ({ label: `${x.label}${cur[0] === x.size[0] && cur[1] === x.size[1] ? "  ✓" : ""}`, icon: "▢", action: () => setSize(path, x.size) })),
      { label: "Reset size", icon: "↺", action: () => setSize(path, null) },
    ]);
  };
  return (
    <div class="shelf">
      <div class="sh-bar">
        <nav class="sh-crumbs" aria-label="Folder">
          <button class="sh-crumb" classList={{ cur: !p.folder, over: dropOn() === "f:" }} data-drop="f:" onClick={() => p.setFolder("")}>{p.module.name}</button>
          <For each={crumbs()}>
            {(c) => (<><span class="sh-sep">›</span><button class="sh-crumb" classList={{ cur: c.path === p.folder, over: dropOn() === `f:${c.path}` }} data-drop={`f:${c.path}`} onClick={() => p.setFolder(c.path)}>{c.name}</button></>)}
          </For>
        </nav>
        <Show when={flat()}><span class="faint sh-note">Searching every folder</span></Show>
        <span class="spacer" />
        <button class="btn sm ghost" onClick={() => newFolder()} title="Group books into folders"><G c="＋" /> Folder</button>
      </div>
    <div class="gallery" ref={grid}>
      <Show when={!flat()}>
        <For each={subfolders()}>
          {(f) => (
            <div class="gcard gfolder" classList={{ over: dropOn() === `f:${f}` }} role="button" tabindex="0" data-drop={`f:${f}`} style={{ "grid-row": "span 2" }}
              onClick={() => p.setFolder(f)} onContextMenu={(e) => folderMenu(e, f)} onPointerDown={(e) => dragCard(e, "f", f)}
              onKeyDown={(e) => e.key === "Enter" && p.setFolder(f)}>
              <div class="gf-mosaic" classList={{ empty: !covers(f).length }}>
                <Show when={covers(f).length} fallback={<span class="gf-ic"><G c="📁" /></span>}>
                  <For each={covers(f)}>{(c) => <img src={imageSrc(c)} alt="" loading="lazy" />}</For>
                </Show>
              </div>
              <div class="gbody"><b>{leaf(f)}</b><div class="bfield">{inside(f).length ? `${inside(f).length} ${inside(f).length === 1 ? "record" : "records"}` : "Empty"}{p.folders.some((x) => parentOf(x) === f) ? `, ${p.folders.filter((x) => parentOf(x) === f).length} ${p.folders.filter((x) => parentOf(x) === f).length === 1 ? "folder" : "folders"}` : ""}</div></div>
            </div>
          )}
        </For>
      </Show>
      <Show when={!flat() && p.folder && !subfolders().length && !here().length}>
        <div class="sh-empty faint">This folder is empty. Drag books onto a folder card, or right-click a book and choose Move to folder.</div>
      </Show>
      <For each={here()}>
        {(r) => {
          const cover = () => (p.view.cover ? valueOf(r, p.view.cover) : null);
          const [bad, setBad] = createSignal(false);
          const size = () => sizeOf(r.path);
          return (
            <div class={`gcard${live()?.[0] === r.path ? " resizing" : ""}`} role="button" tabindex="0"
              style={{ "grid-column": `span ${size()[0]}`, "grid-row": `span ${size()[1]}` }}
              onClick={() => p.open(r.path)} onContextMenu={(e) => menu(e, r.path)} onPointerDown={(e) => dragCard(e, "r", r.path)}>
              <Show when={showsImage(fieldOf(p.module, p.view.cover), cover()) && !bad()} fallback={
                <div class="gcover" style={{ background: `color-mix(in srgb, ${p.module.color || "var(--data, var(--accent))"} 30%, var(--card2))` }}>
                  <span>{r.title.slice(0, 1)}</span>
                </div>
              }>
                <div class="gcover"><img src={imageSrc(cover())} alt="" loading="lazy" onError={() => setBad(true)} /></div>
              </Show>
              <div class="gbody">
                <Show when={flat() && folderOf(r)}><div class="gf-where">{folderOf(r).split("/").join(" › ")}</div></Show>
                <b>{r.title}</b>
                <For each={shownFields()}>{(f) => <Show when={valueOf(r, f.key) != null && valueOf(r, f.key) !== ""}><div class="bfield"><CardField field={f} value={valueOf(r, f.key)} /></div></Show>}</For>
              </div>
              <span class="gsize" title="Drag to resize — right-click for sizes" onPointerDown={(e) => startResize(e, r.path)} onClick={(e) => e.stopPropagation()} />
            </div>
          );
        }}
      </For>
    </div>
    </div>
  );
}

// ---------- record panel ----------
export const VIEW_ICONS: Record<string, string> = { table: "☰", board: "▥", gallery: "▦", list: "≡", calendar: "▣", timeline: "▭", chart: "◔" };
const VIEW_NAMES: Record<string, string> = { table: "Table", board: "Board", gallery: "Gallery", list: "List", calendar: "Calendar", timeline: "Timeline", chart: "Chart" };

function RecordPanel(p: { module: Module; path: string; onClose: () => void; onLookup: (r: RecordData) => void }) {
  const [folderList] = createResource(() => [p.module.id, dataVersion()] as const, ([m]) => api.recordFolders(m).catch(() => [] as string[]));
  const [rec, setRec] = createSignal<RecordData | null>(null);
  const [title, setTitle] = createSignal("");
  const [key, setKey] = createSignal("");
  const [status, setStatus] = createSignal("");
  let queue: Promise<unknown> = Promise.resolve();
  let bodyTimer: number | undefined;
  let bodyDirty = false;
  // a save that failed: that text or those values are only on screen until a later save works
  let unsavedBody = false;
  let unsavedTitle = false;
  /** Fields edited here and not saved yet. Only these are written, so edits made elsewhere survive. */
  let changed: Record<string, any> = {};
  let valuesFailed = false;
  const edits = editLog();
  const valuesWaiting = () => Object.keys(changed).length > 0;

  /** Save what's waiting. False means some of it couldn't be saved. */
  const settle = async () => {
    do { flushBody(); await queue; } while (bodyDirty || valueTimer !== undefined || pendingSaves > 0);
    return !unsavedBody && !unsavedTitle && !valuesWaiting();
  };
  const discard = () => {
    clearTimeout(valueTimer);
    valueTimer = undefined;
    clearTimeout(bodyTimer);
    bodyDirty = unsavedBody = unsavedTitle = false;
    changed = {};
    valuesFailed = false;
  };
  /** Before this record is replaced or closed: saved, or the user agreed to lose the typing. */
  const canLeave = async () => {
    if (await settle()) return true;
    if (!(await confirmDiscard())) return false;
    discard();
    return true;
  };

  const load = async (path: string) => {
    const open = rec()?.path;
    const leaving = !!open && path !== open;
    const stay = () => setRoute({ ...route(), record: open });
    try {
      // following a link changes the record under an open panel: save the old one first
      if (leaving && !(await canLeave())) return stay();
      const r = await api.recordGet(path);
      // more may have been typed into the old record while this one was being read
      if (leaving && !(await canLeave())) return stay();
      setRec(r);
      setTitle(r.title);
      setKey(`${path}:${Date.now()}`);
      setStatus("✓ Saved");
    } catch (e) { fail(e); p.onClose(); }
  };
  createEffect(on(() => p.path, (path) => { if (path !== rec()?.path) load(path); }));
  createEffect(on(externalChange, (c) => {
    const r = rec();
    if (!r || !c.paths.includes(r.path)) return;
    if (bodyDirty || unsavedBody || unsavedTitle || valuesWaiting()) return toast("This record changed on disk. Your unsaved notes were kept, and the other version is saved in the vault's history (.commonplace/history).");
    load(r.path);
  }, { defer: true }));
  // values changed elsewhere in the app (e.g. filled by Look up) → refresh fields, keep typed notes
  createEffect(on(dataVersion, async () => {
    const r = rec();
    // (not while notes are unsaved: reading the file now would pass an outside edit off as already seen)
    if (!r || bodyDirty || unsavedBody || unsavedTitle || valuesWaiting() || valueTimer !== undefined || pendingSaves > 0) return; // our own edits are still on their way: they are newer than disk
    try {
      const fresh = await api.recordGet(r.path);
      if (bodyDirty || valueTimer !== undefined || pendingSaves > 0) return; // an edit began while reading
      setRec((cur) => (cur ? { ...cur, values: { ...fresh.values, ...changed } } : cur));
    } catch {}
  }, { defer: true }));

  /** Saves run one after another so a value change and a body change never race. */
  let pendingSaves = 0;
  const save = (patch: Partial<RecordData>) => {
    pendingSaves++;
    queue = queue.then(async () => {
      const r = rec();
      if (!r) { pendingSaves--; return; }
      setStatus("Saving…");
      let sending: Record<string, any> = {};
      try {
        edits.prune(r.path, changed);
        if (valuesFailed) await api.recordKeepVersion(r.path);
        sending = { ...changed };
        // no title unless this save renames: a title changed elsewhere stays
        const saved = await api.recordSave({ ...r, title: "", ...patch, values: sending });
        valuesFailed = false;
        for (const k of Object.keys(sending)) if (changed[k] === sending[k]) delete changed[k];
        // keep what is on screen (it may be newer than this save); take only the new name and path
        setRec((cur) => (cur ? { ...cur, path: saved.path, title: saved.title } : cur));
        if (saved.path !== r.path && route().record === r.path) setRoute({ ...route(), record: saved.path });
        setStatus("✓ Saved");
        if (patch.body != null) unsavedBody = false;
        if (patch.title !== undefined) unsavedTitle = false;
      } catch (e) {
        if (patch.body != null) unsavedBody = true;
        if (patch.title !== undefined) unsavedTitle = true;
        if (valuesWaiting()) valuesFailed = true;
        setStatus("Not saved");
        fail(e);
      }
      pendingSaves--;
      if (pendingSaves === 0) bump();
    });
    return queue;
  };
  /** Field changes show at once and are saved together a moment later, so rapid clicks (+1 +1 +1) are not dropped or reordered. */
  let valueTimer: number | undefined;
  const setValue = (k: string, v: any) => {
    const r = rec();
    if (!r) return;
    setRec({ ...r, values: { ...r.values, [k]: v } });
    changed[k] = v;
    edits.typed(r.path, k);
    clearTimeout(valueTimer);
    valueTimer = window.setTimeout(() => { valueTimer = undefined; save({ body: null }); }, 250);
  };
  const flushBody = () => {
    if (valueTimer !== undefined || valuesWaiting()) { clearTimeout(valueTimer); valueTimer = undefined; save({ body: null }); }
    if (unsavedTitle && title().trim()) save({ title: title().trim(), body: null });
    clearTimeout(bodyTimer);
    if (!bodyDirty && !unsavedBody) return;
    bodyDirty = false;
    save({ body: rec()?.body ?? "" });
  };
  onCleanup(flushBody);
  guardLeaving({
    blocks: (next) => (next.view !== "collection" || next.module !== p.module.id || !next.record)
      && (bodyDirty || unsavedBody || unsavedTitle || valuesWaiting() || pendingSaves > 0),
    leave: canLeave,
  });
  const commitTitle = () => {
    const t = title().trim();
    if (rec() && t && t !== rec()!.title) save({ title: t, body: null }).then(() => toast("Renamed. Links were updated."));
    else { unsavedTitle = false; setTitle(rec()?.title ?? ""); }
  };
  const remove = async () => {
    const r = rec();
    if (!r || !(await ask({ title: `Delete “${r.title}”?`, message: "The file moves to your vault's .commonplace/trash folder.", ok: "Delete", danger: true }))) return;
    try { await api.recordDelete(r.path); discard(); bump(); p.onClose(); } catch (e) { fail(e); }
  };
  const [backlinks] = createResource(() => (rec() ? `${rec()!.path}|${dataVersion()}` : null), (k) => api.backlinks(k.split("|")[0]));

  const closePanel = async () => { commitFocused(); if (await canLeave()) p.onClose(); };
  const overlay = useOverlay(() => true, closePanel);

  return (
    <>
    <OverlayBackdrop show={overlay()} onClick={closePanel} />
    <div class={`rpanel rp-${openMode()}`}>
      <Show when={rec()}>
        {(r) => (
          <>
            <div class="rp-top">
              <span class="faint"><Ico v={p.module.icon} /> {p.module.name}</span>
              <span class="faint" style={{ "margin-left": "auto", "font-size": "11.5px" }}>{status()}</span>
              <Show when={p.module.lookup}><button class="btn sm" onClick={() => { flushBody(); p.onLookup(r()); }} title={`Fill fields from ${providerName(p.module.lookup!.provider)?.source}`}><G c="⟳" /> Look up</button></Show>
              <OpenModeSwitch />
              <button class="icon-btn" onClick={(e) => openMenu(e, [
                { label: "Copy link", icon: "⧉", action: () => navigator.clipboard.writeText(`[[${r().title}]]`) },
                { label: "Show file in Finder", icon: "📁", action: () => api.reveal(r().path) },
                { sep: true, label: "" },
                { label: "Delete", icon: "🗑", danger: true, action: remove },
              ])}><G c="⋯" /></button>
              <button class="icon-btn" onClick={closePanel} title="Close (Esc)"><G c="✕" /></button>
            </div>
            <Show when={coverFieldOf(p.module)}>{(cf) => <RecordCover field={cf()} value={r().values[cf().key]} color={p.module.color} onChange={(v) => setValue(cf().key, v)} />}</Show>
            <input class="title-input" style={{ "font-size": "26px" }} value={title()} onInput={(e) => setTitle(e.currentTarget.value)} onBlur={commitTitle}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setTitle(r().title); e.currentTarget.blur(); } }} />
            <div class="props rp-props">
              <Show when={(folderList() ?? []).length}>
                <span class="pk" title="Where this record sits inside the collection's folder">Folder</span>
                <span class="pv">
                  <select class="fe-input" value={folderOf(r())} onChange={async (e) => {
                    const select = e.currentTarget;
                    if (!(await settle())) { select.value = folderOf(r()); return; }
                    try { const moved = await api.recordMove(r().path, select.value); setRoute({ ...route(), record: moved.path }); bump(); } catch (err) { fail(err); select.value = folderOf(r()); }
                  }}>
                    <option value="">Top level</option>
                    <For each={folderList()}>{(f) => <option value={f}>{"\u00a0\u00a0".repeat(f.split("/").length - 1) + leaf(f)}</option>}</For>
                  </select>
                </span>
              </Show>
              <For each={p.module.fields}>
                {(f) => (
                  <>
                    <span class="pk" title={`${f.type} — key: ${f.key}`}>{f.name}</span>
                    <span class="pv"><FieldEditor field={f} value={r().values[f.key]} onChange={(v) => setValue(f.key, v)} /></span>
                  </>
                )}
              </For>
              <Show when={!p.module.fields.length}><span class="faint" style={{ "grid-column": "1 / -1" }}>No fields</span></Show>
            </div>
            <Editor toolbar value={r().body ?? ""} docKey={key()} onFollow={followLink} pageTitle={r().title}
              onChange={(body) => { setRec({ ...rec()!, body }); bodyDirty = true; clearTimeout(bodyTimer); bodyTimer = window.setTimeout(flushBody, 700); }}
              placeholder="Notes, quotes, thoughts… Type / for commands, [[ to link." />
            <Show when={backlinks()?.length}>
              <div class="card-h" style={{ "margin-top": "16px" }}><G c="↙" /> Linked from<span class="more">{backlinks()!.length}</span></div>
              <For each={backlinks()}>
                {(b) => <div role="button" tabindex="0" class="li" onClick={() => followLink(b.date ?? b.title)}><div class="t">{b.title || b.date}</div><div class="x">{b.snippet}</div></div>}
              </For>
            </Show>
            <div class="jfoot"><span>Updated {relative(ymd(new Date(r().updated || Date.now())))}</span><a class="spacer" onClick={() => api.reveal(r().path)}>{r().path}</a></div>
          </>
        )}
      </Show>
    </div>
    </>
  );
}

export { openCollection };

