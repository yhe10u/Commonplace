// Logging a habit: check habits toggle, count/duration habits get a small number popover.
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { api, type Habit } from "../lib/api";
import { bump, fail } from "../lib/store";

interface Pop { x: number; y: number; habit: Habit; date: string; value: number }
const [pop, setPop] = createSignal<Pop | null>(null);

export async function setValue(habit: Habit, date: string, value: number | null) {
  try {
    await api.setCheckin(date, habit.id, value && value > 0 ? value : null);
    bump();
  } catch (e) {
    fail(e);
  }
}

/** Click handler for a habit on a given day. */
export function logHabit(e: MouseEvent, habit: Habit, date: string, current: number) {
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
  const onDown = () => close();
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
              <button class="btn sm" onClick={() => commit(p().value - step)}>−{step}</button>
              <input
                ref={input}
                type="number"
                value={p().value || ""}
                placeholder="0"
                onKeyDown={(e) => {
                  if (e.key === "Enter") commit(Number(e.currentTarget.value) || 0);
                  if (e.key === "Escape") close();
                }}
              />
              <button class="btn sm" onClick={() => commit(p().value + step)}>+{step}</button>
              <span class="faint" style={{ "font-size": "12px" }}>/ {p().habit.target} {unitLabel(p().habit)}</span>
              <button class="btn sm pri" onClick={() => commit(p().habit.target)}>Done</button>
            </div>
          </Portal>
        );
      }}
    </Show>
  );
}
