// Habits: weekly grid for logging, today's progress, and per-habit history.
// Each habit is a Markdown file in Habits/; check-ins are monthly CSV files.
import { createEffect, createMemo, createResource, createSignal, For, on, Show } from "solid-js";
import { api, type Habit, type Schedule } from "../lib/api";
import { addDays, DAYS, isoWeek, MONTHS, parse, shortDate, today, weekStart } from "../lib/dates";
import { bump, dataVersion, fail, openJournal, route, toast } from "../lib/store";
import { Heatmap, HeatLegend, Modal, Ring } from "../components/ui";
import { logHabit, unitLabel } from "../components/HabitInput";
import { ask } from "../components/Dialog";
import { G } from "../components/Icon";
import { tabIndent } from "../lib/tabIndent";

export const scheduleText = (s: Schedule) =>
  s.type === "weekdays" ? (s.days.length ? s.days.slice().sort().map((d) => DAYS[d - 1]).join(", ") : "No days picked")
    : s.type === "per_week" ? `${s.times}× a week` : "Every day";

export default function Habits() {
  const [week, setWeek] = createSignal(weekStart(route().date ?? today()));
  const [selected, setSelected] = createSignal<string | null>(null);
  const [form, setForm] = createSignal<Habit | "new" | null>(null);
  const [showArchived, setShowArchived] = createSignal(false);

  createEffect(on(route, (r) => {
    if (r.date) setWeek(weekStart(r.date));
    if (r.habit === "__new") setForm("new");
    else if (r.habit) setSelected(r.habit);
  }));

  const days = createMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week(), i)));
  const [habits] = createResource(dataVersion, () => api.habits());
  const [summary] = createResource(dataVersion, () => api.habitSummary(today()));
  const [checkins] = createResource(() => [week(), dataVersion()] as const, ([w]) => api.checkins(w, addDays(w, 6)));
  const active = () => (habits() ?? []).filter((h) => !h.archived);
  const archived = () => (habits() ?? []).filter((h) => h.archived);
  const values = createMemo(() => new Map((checkins() ?? []).map((c) => [`${c.habit}|${c.date}`, c.value])));
  const stat = (id: string) => summary()?.habits.find((s) => s.id === id);
  const current = createMemo(() => active().find((h) => h.id === selected()) ?? active()[0]);

  const [habitHeat] = createResource(
    () => (current() ? [current()!.id, dataVersion()] as const : null),
    ([id]) => api.habitHeatmap(addDays(today(), -363), today(), id),
  );
  const [detail] = createResource(() => (current() ? [current()!.id, dataVersion()] as const : null), ([id]) => api.habitGet(id));

  const isOff = (h: Habit, d: string) => {
    if (h.created && d < h.created) return true;
    if (h.schedule.type !== "weekdays") return false;
    return !h.schedule.days.includes(((parse(d).getDay() + 6) % 7) + 1);
  };
  const done = (h: Habit, v: number) => (h.kind === "check" ? v >= 1 : v >= h.target);
  const weekLabel = () => {
    const a = parse(week()), b = parse(addDays(week(), 6));
    return `${MONTHS[a.getMonth()].slice(0, 3)} ${a.getDate()} – ${a.getMonth() !== b.getMonth() ? MONTHS[b.getMonth()].slice(0, 3) + " " : ""}${b.getDate()}`;
  };

  const saveNotes = async (h: Habit, notes: string) => {
    if (notes === (detail()?.notes ?? "")) return;
    try { await api.habitSave({ ...h, notes }, today()); bump(); toast("Notes saved"); } catch (e) { fail(e); }
  };
  const setArchived = async (h: Habit, archivedNow: boolean) => {
    try { await api.habitSave({ ...h, archived: archivedNow, notes: null }, today()); bump(); } catch (e) { fail(e); }
  };

  return (
    <section class="view">
      <div class="top">
        <div><h1>Habits</h1><div class="sub">Week {isoWeek(week())} · {weekLabel()} · {active().length} active</div></div>
        <div class="acts">
          <button class="btn" onClick={() => setWeek(addDays(week(), -7))}><G c="‹" /></button>
          <button class="btn" disabled={week() === weekStart(today())} onClick={() => setWeek(weekStart(today()))}>This week</button>
          <button class="btn" onClick={() => setWeek(addDays(week(), 7))}><G c="›" /></button>
          <button class="btn pri" onClick={() => setForm("new")}><G c="＋" /> New habit</button>
        </div>
      </div>

      <div class="hgrid">
        <div class="card" style={{ padding: "16px 18px" }}>
          <Show when={active().length} fallback={
            <div class="empty" style={{ padding: "40px 0" }}>No habits yet.<br /><br /><button class="btn pri" onClick={() => setForm("new")}><G c="＋" /> Create your first habit</button></div>
          }>
            <table class="htable">
              <thead>
                <tr>
                  <th>Habit</th>
                  <For each={days()}>{(d, i) => <th class={d === today() ? "t" : ""}>{DAYS[i()].slice(0, 1)}<br />{parse(d).getDate()}</th>}</For>
                  <th>Streak</th>
                </tr>
              </thead>
              <tbody>
                <For each={active()}>
                  {(h) => (
                    <tr class={current()?.id === h.id ? "sel" : ""}>
                      <td>
                        <div class="hname" onClick={() => setSelected(h.id)} onDblClick={() => setForm(h)} title="Click for details, double-click to edit">
                          <span class="hi" style={{ background: `color-mix(in srgb, ${h.color} 18%, transparent)` }}>{h.icon}</span>
                          <div style={{ "min-width": 0 }}>
                            <b>{h.name}</b>
                            <small>{scheduleText(h.schedule)}{h.kind !== "check" ? ` · ${h.target} ${unitLabel(h)}` : ""}{h.schedule.type === "per_week" ? ` · ${stat(h.id)?.weekDone ?? 0}/${h.schedule.times} this week` : ""}</small>
                          </div>
                        </div>
                      </td>
                      <For each={days()}>
                        {(d) => {
                          const v = () => values().get(`${h.id}|${d}`) ?? 0;
                          const future = () => d > today();
                          return (
                            <td>
                              <span
                                role="button"
                                class="cell"
                                classList={{ d: done(h, v()), part: v() > 0 && !done(h, v()), off: isOff(h, d) && v() === 0, fut: future(), t: d === today() }}
                                style={{ "--hc": h.color }}
                                title={`${shortDate(d)}${v() ? ` · ${v()} ${unitLabel(h)}` : ""}`}
                                onClick={(e) => !future() && logHabit(e, h, d, v())}
                              >{done(h, v()) ? (h.kind === "check" ? "✓" : v()) : v() > 0 ? v() : ""}</span>
                            </td>
                          );
                        }}
                      </For>
                      <td class="streak" title={`Best: ${stat(h.id)?.best ?? 0}`}><G c="🔥" /> {stat(h.id)?.streak ?? 0}{h.schedule.type === "per_week" ? "w" : ""}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
            <p class="faint" style={{ "font-size": "11.5px", "margin-top": "12px" }}>
              Click a square to log it. Count and time habits ask for an amount. Dashed squares are days off for that habit.
            </p>
          </Show>
          <Show when={archived().length}>
            <button class="btn ghost sm" style={{ "margin-top": "10px" }} onClick={() => setShowArchived(!showArchived())}>{showArchived() ? "▾" : "▸"} Archived ({archived().length})</button>
            <Show when={showArchived()}>
              <For each={archived()}>
                {(h) => (
                  <div class="hrow" style={{ cursor: "default" }}>
                    <span>{h.icon}</span><span class="hn">{h.name}</span>
                    <button class="btn sm" onClick={() => setArchived(h, false)}>Restore</button>
                    <button class="btn sm ghost" onClick={() => setForm(h)}>Edit</button>
                  </div>
                )}
              </For>
            </Show>
          </Show>
        </div>

        <div style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
          <div class="card" style={{ padding: "16px" }}>
            <div class="card-h">Today</div>
            <div class="ring">
              <Ring value={summary()?.todayDone ?? 0} total={summary()?.todayDue ?? 0} />
              <div style={{ "font-size": "12.5px", "line-height": 1.7, "min-width": 0 }}>
                <Show when={(summary()?.todayDue ?? 0) > (summary()?.todayDone ?? 0)} fallback={<span class="muted">{summary()?.todayDue ? "Everything done today 🎉" : "Nothing due today"}</span>}>
                  <span class="muted">Still to do:</span><br />
                  <For each={active().filter((h) => stat(h.id)?.dueToday && !stat(h.id)?.doneToday)}>
                    {(h) => <div class="hrow" style={{ padding: "1px 4px", "--hc": h.color }} onClick={(e) => logHabit(e, h, today(), stat(h.id)?.valueToday ?? 0)}><span class="chk"><G c="✓" /></span><b style={{ "font-weight": 500 }}>{h.icon} {h.name}</b></div>}
                  </For>
                </Show>
              </div>
            </div>
            <div class="stats">
              <div class="stat"><div class="k">Completion · 30d</div><div class="v">{summary()?.rate30 != null ? Math.round(summary()!.rate30! * 100) + "%" : "–"}</div></div>
              <div class="stat"><div class="k">Longest streak</div><div class="v">{summary()?.longestStreak ?? 0}</div></div>
              <div class="stat"><div class="k">Perfect days</div><div class="v">{summary()?.perfectDays ?? 0}</div></div>
            </div>
          </div>

          <Show when={current()}>
            {(h) => (
              <div class="card" style={{ padding: "16px" }}>
                <div class="card-h">
                  <span style={{ "font-size": "15px" }}>{h().icon}</span>{h().name}
                  <button class="btn sm spacer" onClick={() => setForm(h())}>Edit</button>
                </div>
                <div class="stats" style={{ "margin-top": 0, "margin-bottom": "12px" }}>
                  <div class="stat"><div class="k">Current streak</div><div class="v">{stat(h().id)?.streak ?? 0}{h().schedule.type === "per_week" ? " wk" : ""}</div></div>
                  <div class="stat"><div class="k">Best streak</div><div class="v">{stat(h().id)?.best ?? 0}</div></div>
                  <div class="stat"><div class="k">30-day rate</div><div class="v">{stat(h().id)?.rate30 != null ? Math.round(stat(h().id)!.rate30! * 100) + "%" : "–"}</div></div>
                </div>
                <Show when={habitHeat()}>
                  <Heatmap days={habitHeat()!} color={h().color} onPick={(d) => openJournal(d)} label={(d) => `${shortDate(d.date)}: ${d.ratio == null ? "not due" : d.ratio >= 1 ? "done" : d.ratio > 0 ? Math.round(d.ratio * 100) + "%" : "missed"}`} />
                </Show>
                <HeatLegend color={h().color} />
                <div class="card-h" style={{ "margin-top": "14px" }}>Notes<span class="more">saved in {h().path}</span></div>
                <textarea
                  class="notes-area"
                  placeholder="Why this habit matters, what helps, what gets in the way…"
                  value={detail()?.notes ?? ""}
                  onKeyDown={tabIndent}
                  onBlur={(e) => saveNotes(h(), e.currentTarget.value)}
                />
              </div>
            )}
          </Show>
        </div>
      </div>

      <Show when={form()}>
        {(f) => (
          <HabitForm
            habit={f() === "new" ? null : (f() as Habit)}
            areas={[...new Set((habits() ?? []).map((h) => h.area).filter(Boolean))]}
            nextOrder={(habits() ?? []).length}
            onClose={() => setForm(null)}
            onSaved={(h) => { setForm(null); setSelected(h?.id ?? null); bump(); }}
          />
        )}
      </Show>
    </section>
  );
}

const EMOJIS = ["✓", "📖", "💧", "🧘", "🏋️", "🏃", "🌙", "✍️", "🥗", "🚶", "🎸", "💊", "🧠", "🌱", "📵", "🧹", "💰", "🙏", "☀️", "🎯"];
const COLORS = ["#7cc79a", "#5cc8c0", "#7aa7e8", "#a98ae8", "#e87a8f", "#e8a25c", "#e2b93b", "#9b9aa2"];

function HabitForm(p: { habit: Habit | null; areas: string[]; nextOrder: number; onClose: () => void; onSaved: (h: Habit | null) => void }) {
  const h = p.habit;
  const [name, setName] = createSignal(h?.name ?? "");
  const [icon, setIcon] = createSignal(h?.icon ?? "✓");
  const [color, setColor] = createSignal(h?.color ?? COLORS[0]);
  const [kind, setKind] = createSignal<Habit["kind"]>(h?.kind ?? "check");
  const [target, setTarget] = createSignal(h?.target ?? 1);
  const [unit, setUnit] = createSignal(h?.unit ?? "");
  const [sched, setSched] = createSignal<Schedule>(h?.schedule ?? { type: "daily", days: [], times: 3 });
  const [area, setArea] = createSignal(h?.area ?? "");
  const [busy, setBusy] = createSignal(false);

  const save = async () => {
    if (!name().trim()) return toast("Give the habit a name");
    if (sched().type === "weekdays" && !sched().days.length) return toast("Pick at least one day");
    setBusy(true);
    try {
      const saved = await api.habitSave({
        id: h?.id ?? "", path: h?.path ?? "", name: name().trim(), icon: icon(), color: color(), kind: kind(),
        target: kind() === "check" ? 1 : Math.max(1, target()), unit: kind() === "duration" ? unit() || "min" : unit(),
        schedule: { ...sched(), times: sched().type === "per_week" ? Math.max(1, sched().times || 1) : 0 },
        area: area().trim(), archived: h?.archived ?? false, created: h?.created ?? "", order: h?.order ?? p.nextOrder, notes: null,
      }, today());
      p.onSaved(saved);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const del = async () => {
    if (!h || !(await ask({ title: `Delete “${h.name}”?`, message: "Its file moves to .ltms/trash. Past check-ins stay in the CSV logs.", ok: "Delete", danger: true }))) return;
    try { await api.habitDelete(h.id); p.onSaved(null); } catch (e) { fail(e); }
  };
  const archive = async () => {
    if (!h) return;
    try { await api.habitSave({ ...h, archived: !h.archived, notes: null }, today()); p.onSaved(null); } catch (e) { fail(e); }
  };
  const toggleDay = (d: number) => {
    const s = sched();
    setSched({ ...s, days: s.days.includes(d) ? s.days.filter((x) => x !== d) : [...s.days, d] });
  };

  return (
    <Modal title={h ? "Edit habit" : "New habit"} onClose={p.onClose} width={500}>
      <label class="field"><span>Name</span><input value={name()} placeholder="e.g. Read 20 minutes" onInput={(e) => setName(e.currentTarget.value)} ref={(el) => !h && queueMicrotask(() => el.focus())} /></label>
      <div class="field"><span>Icon</span>
        <div class="emoji-row">
          <For each={EMOJIS}>{(e) => <button class={icon() === e ? "sel" : ""} onClick={() => setIcon(e)}>{e}</button>}</For>
          <input class="input" style={{ width: "70px" }} maxLength={4} placeholder="other" value={EMOJIS.includes(icon()) ? "" : icon()} onInput={(e) => e.currentTarget.value && setIcon(e.currentTarget.value)} />
        </div>
      </div>
      <div class="field"><span>Color</span>
        <div class="color-row"><For each={COLORS}>{(c) => <button class={color() === c ? "sel" : ""} style={{ background: c }} onClick={() => setColor(c)} />}</For></div>
      </div>
      <div class="field"><span>How do you track it?</span>
        <div class="seg">
          <button class={kind() === "check" ? "on" : ""} onClick={() => setKind("check")}><G c="✓" /> Done / not done</button>
          <button class={kind() === "count" ? "on" : ""} onClick={() => { setKind("count"); if (target() < 2) setTarget(8); }}># Count</button>
          <button class={kind() === "duration" ? "on" : ""} onClick={() => { setKind("duration"); if (target() < 5) setTarget(20); }}><G c="⏱" /> Time</button>
        </div>
      </div>
      <Show when={kind() !== "check"}>
        <div class="row" style={{ "margin-bottom": "12px" }}>
          <label class="field" style={{ "margin-bottom": 0, width: "110px" }}><span>Daily goal</span><input type="number" min="1" value={target()} onInput={(e) => setTarget(Number(e.currentTarget.value))} /></label>
          <label class="field grow" style={{ "margin-bottom": 0 }}><span>Unit</span><input value={unit()} placeholder={kind() === "duration" ? "min" : "glasses, pages, km…"} onInput={(e) => setUnit(e.currentTarget.value)} /></label>
        </div>
      </Show>
      <div class="field"><span>When</span>
        <div class="seg">
          <button class={sched().type === "daily" ? "on" : ""} onClick={() => setSched({ ...sched(), type: "daily" })}>Every day</button>
          <button class={sched().type === "weekdays" ? "on" : ""} onClick={() => setSched({ ...sched(), type: "weekdays" })}>Specific days</button>
          <button class={sched().type === "per_week" ? "on" : ""} onClick={() => setSched({ ...sched(), type: "per_week", times: sched().times || 3 })}>Times per week</button>
        </div>
        <Show when={sched().type === "weekdays"}>
          <div class="days-row"><For each={DAYS}>{(d, i) => <button class={sched().days.includes(i() + 1) ? "on" : ""} onClick={() => toggleDay(i() + 1)}>{d}</button>}</For></div>
        </Show>
        <Show when={sched().type === "per_week"}>
          <div class="row"><input class="input" type="number" min="1" max="7" style={{ width: "70px" }} value={sched().times} onInput={(e) => setSched({ ...sched(), times: Number(e.currentTarget.value) })} /> <span class="muted">times a week, any days</span></div>
        </Show>
      </div>
      <label class="field"><span>Area (optional)</span>
        <input value={area()} list="areas" placeholder="Health, Mind, Work…" onInput={(e) => setArea(e.currentTarget.value)} />
        <datalist id="areas"><For each={p.areas}>{(a) => <option value={a} />}</For></datalist>
      </label>
      <div class="foot">
        <Show when={h}>
          <button class="btn danger" onClick={del}>Delete</button>
          <button class="btn" onClick={archive}>{h?.archived ? "Restore" : "Archive"}</button>
        </Show>
        <button class="btn spacer" onClick={p.onClose}>Cancel</button>
        <button class="btn pri" disabled={busy()} onClick={save}>{h ? "Save" : "Create habit"}</button>
      </div>
    </Modal>
  );
}
