// Logging a habit: check habits toggle, count/duration habits get a small number popover.
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { api, type Habit } from "../lib/api";
import { bump, fail } from "../lib/store";

interface Pop { x: number; y: number; habit: Habit; date: string; value: number }
const [pop, setPop] = createSignal<Pop | null>(null);

// Check-ins are written one after another, in the order you clicked, and the page is
// refreshed once they are done: tapping +1 five times quickly gives five more, in order.
const latest = new Map<string, { value: number; at: number }>(); // what you just set, until the page has caught up
const key = (h: Habit, d: string) => `${h.id}|${d}`;
let writes: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** The value to build the next click on: what you last set (if recent), else what the page shows. */
export const shownValue = (habit: Habit, date: string, current: number) => {
  const l = latest.get(key(habit, date));
  return l && Date.now() - l.at < 2500 ? l.value : current;
};

export function setValue(habit: Habit, date: string, value: number | null) {
  const v = value && value > 0 ? value : 0;
  latest.set(key(habit, date), { value: v, at: Date.now() });
  waiting++;
  writes = writes.then(async () => {
    try {
      await api.setCheckin(date, habit.id, v > 0 ? v : null);
    } catch (e) {
      fail(e);
    }
    waiting--;
    if (waiting === 0) bump();
  });
  return writes;
}

/** Click handler for a habit on a given day. */
export function logHabit(e: MouseEvent, habit: Habit, date: string, current: number) {
  current = shownValue(habit, date, current);
  if (habit.kind === "check") return setValue(habit, date, current >= 1 ? null : 1);
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  setPop({ x: Math.min(r.left, window.innerWidth - 240), y: r.bottom + 6, habit, date, value: current });
}

export const unitLabel = (h: Habit) => (h.kind === "duration" ? h.unit || "min" : h.unit || "");

export function HabitInputHost() {
  let input!: HTMLInputElement;
  const close = () => setPop(null);
  const commit = (v: number) => {
    const p = pop();
    if (!p) return;
    setValue(p.habit, p.date, Math.max(0, v));
    close();
  };
  /** + and − keep the box open so you can tap again and again. */
  const nudge = (d: number) => {
    const p = pop();
    if (!p) return;
    const next = Math.max(0, p.value + d);
    setValue(p.habit, p.date, next);
    setPop({ ...p, value: next });
    if (input) input.value = next ? String(next) : "";
  };
  // a press in a dialog on top (such as "Quit without saving?") isn't a press away from the number
  const onDown = (e: MouseEvent) => { if (!(e.target as Element).closest?.(".k-overlay, .k-pos")) close(); };
  onMount(() => window.addEventListener("mousedown", onDown));
  onCleanup(() => window.removeEventListener("mousedown", onDown));
  return (
    <Show when={pop()}>
      {(p) => {
        const step = p().habit.kind === "duration" ? 5 : 1;
        queueMicrotask(() => input?.select());
        return (
          <Portal>
            <div class="num-pop" style={{ left: `${p().x}px`, top: `${p().y}px` }} onMouseDown={(e) => e.stopPropagation()}>
              <button class="btn sm" onClick={() => nudge(-step)}>−{step}</button>
              <input
                ref={input}
                type="number"
                value={p().value || ""}
                data-unsent={String(p().value || "")}
                placeholder="0"
                onKeyDown={(e) => {
                  if (e.key === "Enter") commit(Number(e.currentTarget.value) || 0);
                  if (e.key === "Escape") close();
                }}
              />
              <button class="btn sm" onClick={() => nudge(step)}>+{step}</button>
              <span class="faint" style={{ "font-size": "12px" }}>/ {p().habit.target} {unitLabel(p().habit)}</span>
              <button class="btn sm pri" onClick={() => commit(p().habit.target)}>Done</button>
            </div>
          </Portal>
        );
      }}
    </Show>
  );
}
