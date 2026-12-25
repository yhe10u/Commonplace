// The Calendar's to-do list: tasks live in Tasks.md as Markdown checkboxes.
// New tasks go on the selected day; overdue ones float to the top.
import { createEffect, createSignal, For, on, Show } from "solid-js";
import { api, type Task } from "../lib/api";
import { addDays, shortDate, today } from "../lib/dates";
import { dataVersion, fail, externalChange } from "../lib/store";
import { openMenu } from "./ui";
import { G } from "./Icon";

export function TasksPane(p: { day: string; style?: Record<string, string>; onClose?: () => void; widget?: { title?: string; editing?: boolean } }) {
  const [tasks, setTasks] = createSignal<Task[]>([]);
  const [draft, setDraft] = createSignal("");
  const [dated, setDated] = createSignal(true);
  const [showDone, setShowDone] = createSignal(false);
  const [editing, setEditing] = createSignal<number | null>(null);
  const load = () => api.tasks().then(setTasks).catch(fail);
  load();
  createEffect(on(externalChange, (c) => { if (c.paths.includes("Tasks.md")) load(); }, { defer: true }));
  createEffect(on(dataVersion, () => { if (editing() === null) load(); }, { defer: true }));

  let saving: Promise<unknown> = Promise.resolve();
  const commit = (next: Task[]) => {
    setTasks(next);
    saving = saving.then(() => api.tasksSave(next)).catch(fail);
  };
  const update = (i: number, patch: Partial<Task>) => commit(tasks().map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const remove = (i: number) => commit(tasks().filter((_, j) => j !== i));
  const add = () => {
    const text = draft().trim();
    if (!text) return;
    commit([...tasks(), { text, done: false, date: dated() ? p.day : undefined }]);
    setDraft("");
  };

  const t0 = today();
  const indexed = () => tasks().map((t, i) => ({ t, i }));
  const overdue = () => indexed().filter((x) => !x.t.done && x.t.date && x.t.date < t0 && x.t.date !== p.day);
  const onDay = () => indexed().filter((x) => x.t.date === p.day && (showDone() || !x.t.done));
  const upcoming = () => indexed().filter((x) => !x.t.done && x.t.date && x.t.date > p.day && x.t.date <= addDays(p.day, 7));
  const undated = () => indexed().filter((x) => !x.t.date && (showDone() || !x.t.done));
  const doneCount = () => tasks().filter((t) => t.done).length;
  const open = () => tasks().filter((t) => !t.done).length;

  const menu = (e: MouseEvent, i: number) => openMenu(e, [
    { label: `Move to ${shortDate(p.day)}`, icon: "📅", action: () => update(i, { date: p.day }) },
    { label: "Tomorrow", icon: "→", action: () => update(i, { date: addDays(tasks()[i].date && tasks()[i].date! > t0 ? tasks()[i].date! : t0, 1) }) },
    { label: "No date", icon: "○", action: () => update(i, { date: undefined }) },
    { sep: true, label: "" },
    { label: "Delete", icon: "🗑", danger: true, action: () => remove(i) },
  ]);

  const Row = (x: { t: Task; i: number }, showDate = false) => (
    <div class="td-row" classList={{ done: x.t.done }} onContextMenu={(e) => menu(e, x.i)}>
      <button class="td-chk" classList={{ on: x.t.done }} aria-label={x.t.done ? "Mark not done" : "Mark done"} onClick={() => update(x.i, { done: !x.t.done })}><G c="✓" /></button>
      <Show when={editing() === x.i} fallback={<span class="td-t" onDblClick={() => setEditing(x.i)}>{x.t.text}</span>}>
        <input class="td-edit" value={x.t.text} ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = x.t.text; e.currentTarget.blur(); } }}
          onBlur={(e) => { const v = e.currentTarget.value.trim(); setEditing(null); if (!v) remove(x.i); else if (v !== x.t.text) update(x.i, { text: v }); }} />
      </Show>
      <Show when={showDate && x.t.date}><span class="td-d" classList={{ late: !!x.t.date && x.t.date < t0 && !x.t.done }}>{shortDate(x.t.date!).replace(/^\w+, /, "")}</span></Show>
      <button class="td-x" title="Delete" onClick={() => remove(x.i)}><G c="✕" /></button>
    </div>
  );

  return (
    <div class={p.widget ? "td td-w" : "cal-pane td"} style={p.style}>
      <Show when={p.widget} fallback={
        <header>To-do <b>{open()} open</b>
          <Show when={doneCount()}><button class="td-done" onClick={() => setShowDone(!showDone())}>{showDone() ? "Hide done" : `${doneCount()} done`}</button></Show>
          <Show when={p.onClose}><span class="x" onClick={() => p.onClose!()}><G c="✕" /></span></Show>
        </header>
      }>
        <div class="w-h"><span class="t"><G c="✓" /> {p.widget!.title || "To-do"}</span>
          <span class="more">{open()} open<Show when={doneCount()}> — <a style={{ cursor: "pointer" }} onClick={() => setShowDone(!showDone())}>{showDone() ? "hide done" : `${doneCount()} done`}</a></Show></span>
        </div>
      </Show>
      <div class="td-add">
        <input class="input" data-unsent="" placeholder="Add a task…" value={draft()} onInput={(e) => setDraft(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <button class="td-when" classList={{ on: dated() }} title={dated() ? "Goes on the selected day. Click for no date." : "No date. Click to put it on the selected day."} onClick={() => setDated(!dated())}>
          {dated() ? (p.day === t0 ? "Today" : shortDate(p.day).replace(/^\w+, /, "")) : "No date"}
        </button>
      </div>
      <div class="td-list">
        <Show when={overdue().length}><div class="td-sec late">Overdue</div><For each={overdue()}>{(x) => Row(x, true)}</For></Show>
        <div class="td-sec">{p.day === t0 ? "Today" : shortDate(p.day)}</div>
        <For each={onDay()} fallback={<div class="td-empty faint">Nothing for this day</div>}>{(x) => Row(x)}</For>
        <Show when={upcoming().length}><div class="td-sec">Next 7 days</div><For each={upcoming()}>{(x) => Row(x, true)}</For></Show>
        <Show when={undated().length}><div class="td-sec">No date</div><For each={undated()}>{(x) => Row(x)}</For></Show>
      </div>
    </div>
  );
}
