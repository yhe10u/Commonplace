// Write or change a journal or note template. Templates are Markdown files in the
// vault's Templates folder; this edits the file's text, its name and its icon.
import { createResource, createSignal, Show } from "solid-js";
import { api, type TemplateTarget } from "../lib/api";
import { bump, fail, toast } from "../lib/store";
import { Modal } from "./ui";
import { ask } from "./Dialog";
import { tabIndent } from "../lib/tabIndent";

export default function TemplateEditor(p: { name: string | null; isDefault: boolean; onClose: () => void; target?: TemplateTarget }) {
  const target = () => p.target ?? "journal";
  const forNotes = () => target() === "note";
  const [name, setName] = createSignal(p.name ?? "");
  const [icon, setIcon] = createSignal("");
  const [body, setBody] = createSignal("");
  const [useForNew, setUseForNew] = createSignal(p.isDefault);
  const [busy, setBusy] = createSignal(false);
  const [doc] = createResource(
    () => p.name,
    async (n) => {
      const d = await api.templateGet(n);
      setIcon(d.icon);
      setBody(d.body);
      return d;
    },
  );

  const save = async () => {
    if (!name().trim()) return toast("Give the template a name");
    setBusy(true);
    try {
      const saved = await api.templateSave(p.name, { name: name().trim(), icon: icon().trim(), body: body() }, target());
      if (useForNew() && !p.isDefault) await api.templateDefault(saved, target());
      if (!useForNew() && p.isDefault) await api.templateDefault("Blank", target());
      bump();
      toast(p.name ? "Template saved" : `Template "${saved}" created`);
      p.onClose();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!p.name || !(await ask({ title: `Delete "${p.name}"?`, message: `The template file moves to your vault's .ltms/trash folder. ${forNotes() ? "Notes" : "Entries"} already written with it stay as they are.`, ok: "Delete", danger: true }))) return;
    try {
      await api.templateDelete(p.name, target());
      bump();
      p.onClose();
    } catch (err) { fail(err); }
  };

  return (
    <Modal title={p.name ? "Edit template" : "New template"} onClose={p.onClose} width={560}>
      <Show when={!p.name || doc()} fallback={<div class="faint">Loading…</div>}>
        <div class="tpl-ed">
          <div class="tpl-ed-row">
            <label class="tpl-ed-icon">
              <span>Icon</span>
              <input class="input" maxLength={4} placeholder="☀️" value={icon()} onInput={(e) => setIcon(e.currentTarget.value)} />
            </label>
            <label class="tpl-ed-name">
              <span>Name</span>
              <input class="input" placeholder={forNotes() ? "e.g. Book" : "e.g. Gym day"} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
            </label>
          </div>
          <label class="tpl-ed-body">
            <span>Text</span>
            <textarea
              class="input"
              spellcheck={false}
              placeholder={forNotes() ? "**Author:** \n**Why it matters:** \n\n## Key ideas\n- " : "## What happened\n\n\n## Tomorrow\n- [ ] "}
              value={body()}
              onInput={(e) => setBody(e.currentTarget.value)}
              onKeyDown={(e) => { tabIndent(e); if (e.metaKey && e.key === "s") { e.preventDefault(); save(); } }}
            />
          </label>
          <div class="faint tpl-ed-hint">
            {forNotes() ? "Markdown. These fill in with the day you use it: " : "Markdown. These fill in with the entry's date: "}{"{{date}}"}, {"{{long_date}}"}, {"{{weekday}}"}, {"{{yesterday}}"}, {"{{tomorrow}}"}, {"{{week}}"}.
          </div>
          <label class="tpl-ed-check">
            <input type="checkbox" checked={useForNew()} onChange={(e) => setUseForNew(e.currentTarget.checked)} />
            {forNotes() ? "New notes start with this template" : "New days start with this template"}
          </label>
        </div>
        <div class="foot">
          <Show when={p.name}><button class="btn" style={{ color: "var(--rose)" }} onClick={remove}>Delete</button></Show>
          <button class="btn spacer" onClick={p.onClose}>Cancel</button>
          <button class="btn pri" disabled={busy()} onClick={save}>{p.name ? "Save" : "Create"}</button>
        </div>
      </Show>
    </Modal>
  );
}
