// The no-code collection builder: pick a starter template or start blank,
// then edit basics, fields, views and the record template. Saving writes the
// manifest to .ltms/modules/<id>.module.json (the same file Claude can write).
import { createResource, createSignal, For, Show } from "solid-js";
import { api, type Field, type Filter, type LookupProvider, type Module, type View } from "../lib/api";
import { autoMap, PROVIDERS, providerName } from "../components/Lookup";
import { FIELD_TYPES, isChoice, OPTION_COLORS } from "../lib/collections";
import { bump, fail, openCollection, setBuilderFor, toast } from "../lib/store";
import { Modal } from "../components/ui";
import { ask } from "../components/Dialog";
import { G } from "../components/Icon";

const ICONS = ["📚", "🎬", "🌸", "◆", "🎮", "🎧", "🍳", "✈️", "💡", "👥", "🏋️", "🪴", "💰", "🎓", "🧪", "📝", "🗂", "⭐"];
const COLORS = ["#7aa7e8", "#e87a8f", "#a98ae8", "#e8a25c", "#7cc79a", "#5cc8c0", "#e2b93b", "#9b9aa2"];
const blank = (): Module => ({
  id: "", name: "", icon: "🗂", color: COLORS[0], folder: "", description: "", fields: [
    { key: "", name: "Status", type: "status", options: [{ value: "To do", color: OPTION_COLORS[0] }, { value: "In progress", color: OPTION_COLORS[1] }, { value: "Done", color: OPTION_COLORS[2] }] },
  ], views: [], template: "",
});

export default function Builder(p: { id: string }) {
  const isNew = p.id === "__new";
  const [step, setStep] = createSignal<"pick" | "edit">(isNew ? "pick" : "edit");
  const [draft, setDraft] = createSignal<Module | null>(null);
  const [original, setOriginal] = createSignal<Module | null>(null);
  const [tab, setTab] = createSignal<"basics" | "fields" | "views" | "template">("basics");
  const [busy, setBusy] = createSignal(false);
  const [templates] = createResource(() => api.moduleTemplates());
  const [modules] = createResource(() => api.modules());
  const [editingView, setEditingView] = createSignal<View | null>(null);

  if (!isNew) {
    api.modules().then((ms) => {
      const m = ms.find((x) => x.id === p.id);
      if (m) { setDraft(structuredClone(m)); setOriginal(m); } else setBuilderFor(null);
    });
  }
  const close = () => setBuilderFor(null);
  const set = (patch: Partial<Module>) => setDraft({ ...draft()!, ...patch });
  const setField = (i: number, patch: Partial<Field>) => set({ fields: draft()!.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const moveField = (i: number, d: number) => {
    const fs = [...draft()!.fields];
    const j = i + d;
    if (j < 0 || j >= fs.length) return;
    [fs[i], fs[j]] = [fs[j], fs[i]];
    set({ fields: fs });
  };
  const savedKey = (f: Field) => !!f.key && !!original()?.fields.some((o) => o.key === f.key);

  const pick = (t: Module | null) => {
    const m = t ? structuredClone(t) : blank();
    setDraft(m);
    setStep("edit");
    setTab(t ? "basics" : "basics");
  };

  const save = async () => {
    const d = draft()!;
    if (!d.name.trim()) { setTab("basics"); return toast("Give the collection a name"); }
    setBusy(true);
    try {
      const saved = await api.moduleSave(d);
      bump();
      close();
      openCollection(saved.id);
      toast(isNew ? `Created ${saved.name}. Records go in ${saved.folder}/` : "Saved");
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const remove = async () => {
    const m = original();
    if (!m || !(await ask({
      title: `Delete the “${m.name}” collection?`,
      message: `Its ${m.count ?? 0} record files stay in ${m.folder}/ and become ordinary notes. Only the collection's setup (fields and views) is removed.`,
      ok: "Delete collection", danger: true,
    }))) return;
    try { await api.moduleDelete(m.id); bump(); close(); toast("Collection removed. Its files are still in your vault."); } catch (e) { fail(e); }
  };
  /** Renaming an option of a saved field also rewrites it in every record. */
  const renameOption = async (f: Field, i: number, oi: number, value: string) => {
    const old = f.options![oi].value;
    const v = value.trim();
    if (!v || v === old) return;
    const opts = f.options!.map((o, k) => (k === oi ? { ...o, value: v } : o));
    setField(i, { options: opts });
    if (savedKey(f) && original()?.fields.find((o) => o.key === f.key)?.options?.some((o) => o.value === old)) {
      try { const n = await api.moduleRenameOption(original()!.id, f.key, old, v); if (n) toast(`Updated ${n} record${n === 1 ? "" : "s"}`); bump(); } catch (e) { fail(e); }
    }
  };

  return (
    <Modal title={isNew ? (step() === "pick" ? "New collection" : `New collection: ${draft()?.name || "untitled"}`) : `Edit ${draft()?.name ?? ""}`} onClose={close} width={step() === "pick" ? 720 : 680} class="builder">
      <Show when={step() === "pick"}>
        <p class="muted" style={{ "margin-bottom": "14px" }}>Start from a template and change anything later, or start blank. Each record is a Markdown file; fields live at the top of the file.</p>
        <div class="tpl-grid">
          <For each={templates()}>
            {(t) => (
              <button class="tpl-card" onClick={() => pick(t)} style={{ "--tc": t.color }}>
                <span class="ti">{t.icon}</span><b>{t.name}</b><small>{t.description}</small>
                <span class="tf">{t.fields.map((f) => f.name).slice(0, 5).join(" · ")}</span>
              </button>
            )}
          </For>
          <button class="tpl-card" onClick={() => pick(null)}><span class="ti"><G c="＋" /></span><b>Blank</b><small>Your own fields from scratch.</small><span class="tf">Status</span></button>
        </div>
      </Show>

      <Show when={step() === "edit" && draft()}>
        <div class="seg" style={{ "margin-bottom": "14px" }}>
          <For each={[["basics", "Basics"], ["fields", `Fields (${draft()!.fields.length})`], ["views", `Views (${Math.max(draft()!.views.length, 1)})`], ["template", "Template"]] as const}>
            {([k, l]) => <button class={tab() === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>}
          </For>
        </div>

        <Show when={tab() === "basics"}>
          <label class="field"><span>Name</span><input value={draft()!.name} placeholder="e.g. Books, Recipes, People" onInput={(e) => set({ name: e.currentTarget.value })} ref={(el) => isNew && queueMicrotask(() => el.focus())} /></label>
          <div class="field"><span>Icon</span>
            <div class="emoji-row">
              <For each={ICONS}>{(i) => <button class={draft()!.icon === i ? "sel" : ""} onClick={() => set({ icon: i })}>{i}</button>}</For>
              <input class="input" style={{ width: "70px" }} maxLength={4} placeholder="other" value={ICONS.includes(draft()!.icon) ? "" : draft()!.icon} onInput={(e) => e.currentTarget.value && set({ icon: e.currentTarget.value })} />
            </div>
          </div>
          <div class="field"><span>Color</span><div class="color-row"><For each={COLORS}>{(c) => <button class={draft()!.color === c ? "sel" : ""} style={{ background: c }} onClick={() => set({ color: c })} />}</For></div></div>
          <div class="field"><span>Fill details from (optional)</span>
            <select value={draft()!.lookup?.provider ?? ""} onChange={(e) => {
              const pv = e.currentTarget.value as LookupProvider | "";
              set({ lookup: pv ? { provider: pv, map: autoMap(draft()!, pv) } : null });
            }}>
              <option value="">Nothing: I'll type everything</option>
              <For each={PROVIDERS}>{(pv) => <option value={pv.id}>{pv.label}: {pv.source}</option>}</For>
            </select>
            <Show when={draft()!.lookup}>
              <small class="faint">Adding a record searches this catalogue first, and records get a "⟳ Look up" button. Choose which field each detail goes into:</small>
              <div style={{ "margin-top": "6px" }}>
                <For each={providerName(draft()!.lookup!.provider)?.fields ?? []}>
                  {(pf) => (
                    <div class="map-row">
                      <span class="muted">{pf === "cover" ? "Cover image" : pf[0].toUpperCase() + pf.slice(1)}</span>
                      <select class="input" value={draft()!.lookup!.map[pf] ?? ""} onChange={(e) => {
                        const map = { ...draft()!.lookup!.map };
                        if (e.currentTarget.value) map[pf] = e.currentTarget.value; else delete map[pf];
                        set({ lookup: { ...draft()!.lookup!, map } });
                      }}>
                        <option value="">Don't fill</option>
                        <For each={draft()!.fields.filter((f) => f.key)}>{(f) => <option value={f.key}>{f.name}</option>}</For>
                      </select>
                    </div>
                  )}
                </For>
                <Show when={draft()!.fields.some((f) => !f.key)}><small class="faint">New fields can be chosen here after you save.</small></Show>
              </div>
            </Show>
          </div>
          <label class="field"><span>Description (optional)</span><input value={draft()!.description} onInput={(e) => set({ description: e.currentTarget.value })} /></label>
          <label class="field"><span>Folder in your vault</span>
            <input value={isNew ? draft()!.folder : draft()!.folder} disabled={!isNew} placeholder={draft()!.name || "Same as the name"} onInput={(e) => set({ folder: e.currentTarget.value })} />
            <small class="faint">{isNew ? "Records are saved as Markdown files here. If the folder already has .md files, they join this collection." : "The folder can't change once records exist."}</small>
          </label>
        </Show>

        <Show when={tab() === "fields"}>
          <p class="faint" style={{ "font-size": "12px", "margin-bottom": "10px" }}>Every record also has a name (its file name) and free notes below the fields.</p>
          <For each={draft()!.fields}>
            {(f, i) => (
              <div class="frow2">
                <div class="row">
                  <span class="ftype">{FIELD_TYPES.find((t) => t.type === f.type)?.icon}</span>
                  <input class="input grow" value={f.name} placeholder="Field name" onInput={(e) => setField(i(), { name: e.currentTarget.value })} />
                  <select class="input" style={{ width: "150px" }} value={f.type}
                    onChange={(e) => {
                      const type = e.currentTarget.value as Field["type"];
                      setField(i(), { type, options: isChoice({ ...f, type }) ? f.options?.length ? f.options : [{ value: "Option 1", color: OPTION_COLORS[1] }] : f.options });
                    }}>
                    <For each={FIELD_TYPES}>{(t) => <option value={t.type}>{t.label}</option>}</For>
                  </select>
                  <button class="icon-btn" onClick={() => moveField(i(), -1)} title="Move up"><G c="↑" /></button>
                  <button class="icon-btn" onClick={() => moveField(i(), 1)} title="Move down"><G c="↓" /></button>
                  <button class="icon-btn" title="Remove field" onClick={() => {
                    set({ fields: draft()!.fields.filter((_, j) => j !== i()) });
                    if (savedKey(f)) toast("Removed. Existing values stay in the record files.");
                  }}><G c="✕" /></button>
                </div>
                <Show when={isChoice(f)}>
                  <div class="opts">
                    <For each={f.options ?? []}>
                      {(o, oi) => (
                        <span class="opt-edit" style={{ "--oc": o.color }}>
                          <button class="dot" title="Change color" onClick={() => setField(i(), { options: f.options!.map((x, k) => (k === oi() ? { ...x, color: OPTION_COLORS[(OPTION_COLORS.indexOf(x.color) + 1) % OPTION_COLORS.length] } : x)) })} />
                          <input value={o.value} size={Math.max(4, o.value.length)} onChange={(e) => renameOption(f, i(), oi(), e.currentTarget.value)} />
                          <button class="x" onClick={() => setField(i(), { options: f.options!.filter((_, k) => k !== oi()) })}><G c="✕" /></button>
                        </span>
                      )}
                    </For>
                    <button class="btn sm ghost" onClick={() => setField(i(), { options: [...(f.options ?? []), { value: `Option ${(f.options?.length ?? 0) + 1}`, color: OPTION_COLORS[(f.options?.length ?? 0) % OPTION_COLORS.length] }] })}><G c="＋" /> option</button>
                  </div>
                </Show>
                <Show when={f.type === "relation"}>
                  <div class="row" style={{ "margin-top": "6px" }}>
                    <span class="faint" style={{ "font-size": "12px" }}>Links to</span>
                    <select class="input" style={{ width: "220px" }} value={f.to ?? "any"} onChange={(e) => setField(i(), { to: e.currentTarget.value })}>
                      <option value="any">Any page</option><option value="notes">Notes</option><option value="journal">Journal days</option><option value="habits">Habits</option>
                      <For each={(modules() ?? []).filter((m) => m.id !== draft()!.id)}>{(m) => <option value={m.id}>{m.icon} {m.name}</option>}</For>
                    </select>
                  </div>
                </Show>
                <Show when={!isChoice(f) && f.type !== "relation"}><small class="faint fhint">{FIELD_TYPES.find((t) => t.type === f.type)?.hint}</small></Show>
              </div>
            )}
          </For>
          <button class="btn" onClick={() => set({ fields: [...draft()!.fields, { key: "", name: `Field ${draft()!.fields.length + 1}`, type: "text" }] })}><G c="＋" /> Add field</button>
        </Show>

        <Show when={tab() === "views"}>
          <p class="faint" style={{ "font-size": "12px", "margin-bottom": "10px" }}>Views show the same records in different ways. Boards group by a Status or Select field.</p>
          <For each={draft()!.views.length ? draft()!.views : [{ id: "", name: "Table", type: "table", fields: [], filters: [] } as View]}>
            {(v, i) => (
              <div class="frow2 row">
                <span class="ftype">{v.type === "board" ? "▥" : v.type === "gallery" ? "▦" : "☰"}</span>
                <b class="grow" style={{ "font-weight": 500 }}>{v.name}</b>
                <span class="faint" style={{ "font-size": "12px" }}>{v.type}{v.groupBy ? ` · by ${draft()!.fields.find((f) => f.key === v.groupBy)?.name ?? v.groupBy}` : ""}</span>
                <button class="btn sm" onClick={() => setEditingView({ ...v, id: v.id || `__${i()}` })}>Edit</button>
                <Show when={draft()!.views.length > 1}><button class="icon-btn" onClick={() => set({ views: draft()!.views.filter((_, j) => j !== i()) })}><G c="✕" /></button></Show>
              </div>
            )}
          </For>
          <div class="row">
            <button class="btn" onClick={() => set({ views: [...draft()!.views, { id: "", name: "Table", type: "table", fields: [], filters: [] }] })}><G c="＋" /> Table</button>
            <button class="btn" onClick={() => {
              const g = draft()!.fields.find((f) => f.type === "status") ?? draft()!.fields.find(isChoice);
              if (!g) return toast("Add a Status or Select field first: a board needs it for columns.");
              set({ views: [...draft()!.views, { id: "", name: "Board", type: "board", groupBy: g.key || undefined, fields: [], filters: [] }] });
              if (!g.key) toast("Save first, then pick the board's column field with Edit.");
            }}><G c="＋" /> Board</button>
            <button class="btn" onClick={() => set({ views: [...draft()!.views, { id: "", name: "Gallery", type: "gallery", cover: draft()!.fields.find((f) => f.type === "url")?.key, fields: [], filters: [] }] })}><G c="＋" /> Gallery</button>
          </div>
        </Show>

        <Show when={tab() === "template"}>
          <p class="faint" style={{ "font-size": "12px", "margin-bottom": "8px" }}>The starting notes for each new record. Markdown; {"{{date}}"} and {"{{weekday}}"} are filled in.</p>
          <textarea class="notes-area" style={{ "min-height": "200px", "font-family": "var(--mono)", "font-size": "12.5px" }} value={draft()!.template} onInput={(e) => set({ template: e.currentTarget.value })} />
        </Show>

        <div class="foot">
          <Show when={!isNew}><button class="btn danger" onClick={remove}>Delete collection</button></Show>
          <Show when={isNew}><button class="btn ghost" onClick={() => setStep("pick")}><G c="‹" /> Templates</button></Show>
          <button class="btn spacer" onClick={close}>Cancel</button>
          <button class="btn pri" disabled={busy()} onClick={save}>{isNew ? "Create collection" : "Save"}</button>
        </div>
      </Show>

      <Show when={editingView()}>
        {(v) => (
          <ViewEditor module={draft()!} view={v()} onClose={() => setEditingView(null)} onSave={(nv) => {
            const views = draft()!.views.length ? draft()!.views : [{ id: "", name: "Table", type: "table" as const, fields: [], filters: [] }];
            const idx = v().id.startsWith("__") ? Number(v().id.slice(2)) : views.findIndex((x) => x.id === v().id);
            set({ views: views.map((x, j) => (j === idx ? { ...nv, id: v().id.startsWith("__") ? x.id : nv.id } : x)) });
            setEditingView(null);
          }} />
        )}
      </Show>
    </Modal>
  );
}

const OPS: [Filter["op"], string][] = [["is", "is"], ["is_not", "is not"], ["contains", "contains"], ["empty", "is empty"], ["not_empty", "is not empty"], ["gt", ">"], ["lt", "<"]];

/** Name, type, grouping, sorting, visible fields and filters of one view. */
export function ViewEditor(p: { module: Module; view: View; onClose: () => void; onSave: (v: View) => void }) {
  const [v, setV] = createSignal<View>(structuredClone(p.view));
  const set = (patch: Partial<View>) => setV({ ...v(), ...patch });
  const fields = () => p.module.fields.filter((f) => f.key);
  const shown = () => (v().fields.length ? v().fields : fields().map((f) => f.key));
  const toggleField = (k: string) => set({ fields: shown().includes(k) ? shown().filter((x) => x !== k) : [...shown(), k] });
  const moveField = (k: string, d: number) => {
    const list = [...shown()];
    const i = list.indexOf(k), j = i + d;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    set({ fields: list });
  };
  const setFilter = (i: number, patch: Partial<Filter>) => set({ filters: v().filters.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  return (
    <Modal title="Edit view" onClose={p.onClose} width={560}>
      <div class="row" style={{ "margin-bottom": "12px" }}>
        <input class="input grow" value={v().name} onInput={(e) => set({ name: e.currentTarget.value })} />
        <div class="seg">
          <For each={[["table", "☰ Table"], ["board", "▥ Board"], ["gallery", "▦ Gallery"]] as const}>
            {([t, l]) => <button class={v().type === t ? "on" : ""} onClick={() => set({ type: t })}>{l}</button>}
          </For>
        </div>
      </div>
      <Show when={v().type === "board"}>
        <label class="field"><span>Columns from</span>
          <select value={v().groupBy ?? ""} onChange={(e) => set({ groupBy: e.currentTarget.value || undefined })}>
            <option value="">Pick a field…</option>
            <For each={fields().filter(isChoice)}>{(f) => <option value={f.key}>{f.name}</option>}</For>
          </select>
        </label>
      </Show>
      <Show when={v().type === "gallery"}>
        <label class="field"><span>Cover image from</span>
          <select value={v().cover ?? ""} onChange={(e) => set({ cover: e.currentTarget.value || undefined })}>
            <option value="">None (colored card)</option>
            <For each={fields().filter((f) => f.type === "url")}>{(f) => <option value={f.key}>{f.name}</option>}</For>
          </select>
        </label>
      </Show>
      <div class="field"><span>Sort by</span>
        <div class="row">
          <select class="input grow" value={v().sortBy ?? ""} onChange={(e) => set({ sortBy: e.currentTarget.value || undefined })}>
            <option value="">Name (A–Z)</option><option value="title">Name</option><option value="updated">Last edited</option>
            <For each={fields()}>{(f) => <option value={f.key}>{f.name}</option>}</For>
          </select>
          <div class="seg">
            <button class={!v().sortDesc ? "on" : ""} onClick={() => set({ sortDesc: false })}><G c="↑" /> Ascending</button>
            <button class={v().sortDesc ? "on" : ""} onClick={() => set({ sortDesc: true })}><G c="↓" /> Descending</button>
          </div>
        </div>
      </div>
      <div class="field"><span>Fields shown</span>
        <div class="vf-list">
          <For each={[...shown().map((k) => fields().find((f) => f.key === k)).filter((f): f is Field => !!f), ...fields().filter((f) => !shown().includes(f.key))]}>
            {(f) => (
              <div class="vf">
                <input type="checkbox" checked={shown().includes(f.key)} onChange={() => toggleField(f.key)} />
                <span class="grow">{f.name}</span>
                <Show when={shown().includes(f.key)}>
                  <button class="icon-btn" onClick={() => moveField(f.key, -1)}><G c="↑" /></button>
                  <button class="icon-btn" onClick={() => moveField(f.key, 1)}><G c="↓" /></button>
                </Show>
              </div>
            )}
          </For>
        </div>
      </div>
      <div class="field"><span>Show only records where</span>
        <For each={v().filters}>
          {(flt, i) => {
            const f = () => fields().find((x) => x.key === flt.field);
            return (
              <div class="row" style={{ "margin-bottom": "6px" }}>
                <select class="input" style={{ width: "150px" }} value={flt.field} onChange={(e) => setFilter(i(), { field: e.currentTarget.value, value: "" })}>
                  <For each={fields()}>{(x) => <option value={x.key}>{x.name}</option>}</For>
                </select>
                <select class="input" style={{ width: "120px" }} value={flt.op} onChange={(e) => setFilter(i(), { op: e.currentTarget.value as Filter["op"] })}>
                  <For each={OPS}>{([o, l]) => <option value={o}>{l}</option>}</For>
                </select>
                <Show when={!flt.op.includes("empty")}>
                  <Show when={isChoice(f())} fallback={<input class="input grow" value={flt.value ?? ""} onInput={(e) => setFilter(i(), { value: e.currentTarget.value })} />}>
                    <select class="input grow" value={flt.value ?? ""} onChange={(e) => setFilter(i(), { value: e.currentTarget.value })}>
                      <option value="">—</option>
                      <For each={f()?.options ?? []}>{(o) => <option value={o.value}>{o.value}</option>}</For>
                    </select>
                  </Show>
                </Show>
                <button class="icon-btn" onClick={() => set({ filters: v().filters.filter((_, j) => j !== i()) })}><G c="✕" /></button>
              </div>
            );
          }}
        </For>
        <button class="btn sm" style={{ "align-self": "flex-start" }} disabled={!fields().length} onClick={() => set({ filters: [...v().filters, { field: fields()[0].key, op: "is", value: "" }] })}><G c="＋" /> Filter</button>
      </div>
      <div class="foot">
        <button class="btn spacer" onClick={p.onClose}>Cancel</button>
        <button class="btn pri" onClick={() => p.onSave({ ...v(), fields: v().fields.length === fields().length && v().fields.every((k, i) => k === fields()[i].key) ? [] : v().fields })}>Apply</button>
      </div>
    </Modal>
  );
}
