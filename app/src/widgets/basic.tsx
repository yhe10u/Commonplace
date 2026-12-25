// Home widgets. Each receives its widget record and an `update` for its config.
import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { Ico } from "../components/Icon";
import { api, type Widget } from "../lib/api";
import { habitList, habitSummary, journalStats, todayEntry, yearHeat } from "../lib/data";
import { addDays, greeting, longDate, MOODS, parse, relative, today } from "../lib/dates";
import { bump, config, dataVersion, fail, go, openCalendar, openCollection, openHabit, openJournal, openNote, setCaptureOpen } from "../lib/store";
import { type ChartPoint, Heatmap, HeatLegend, MiniCalendar, MoodChart, MoodPicker, range } from "../components/ui";
import { logHabit, unitLabel } from "../components/HabitInput";
import { G } from "../components/Icon";
import { TasksPane } from "../components/TasksPane";

export interface WidgetProps { widget: Widget; update: (config: Record<string, any>) => void; editing: boolean }

// ---------- greeting + quick journal ----------
export function Greeting(_: WidgetProps) {
  const [entry, { refetch }] = createResource(dataVersion, todayEntry);
  const [text, setText] = createSignal("");
  const save = async (patch: { mood?: number | null; append?: string }) => {
    try {
      const e = await api.journalGet(today());
      let body = e.body;
      if (patch.append) {
        const marker = "## What happened\n";
        const i = body.indexOf(marker);
        body = i >= 0 ? body.slice(0, i + marker.length) + patch.append + "\n" + body.slice(i + marker.length) : `${body.trimEnd()}\n\n${patch.append}\n`;
      }
      await api.journalSave({ ...e, body, mood: patch.mood !== undefined ? patch.mood : e.mood });
      bump();
      refetch();
      return true;
    } catch (err) { fail(err); return false; }
  };
  const submit = async () => {
    const t = text().trim();
    if (t && !(await save({ append: t }))) return; // not written: the box keeps what you typed
    setText("");
    openJournal(today());
  };
  const name = () => (config().name ? `, ${config().name}` : "");
  return (
    <>
      <div class="date">{longDate(today())}</div>
      <h2>{greeting()}{name()}.<br />
        <span>{entry()?.exists && entry()!.title ? `Today: “${entry()!.title}”` : "What's one thing worth remembering from today?"}</span>
      </h2>
      <div class="prompt">
        <input
          data-unsent=""
          placeholder={entry()?.exists ? "Add to today's journal…" : "Start today's journal…"}
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />
        <MoodPicker value={entry()?.mood} onChange={(m) => save({ mood: m })} />
      </div>
    </>
  );
}

// ---------- scorecard ----------
export const METRICS: Record<string, string> = {
  journal_streak: "Journal streak",
  habits_today: "Habits today",
  mood_avg_30: "Average mood — 30 days",
  energy_avg_30: "Average energy — 30 days",
  habit_rate_30: "Habit completion — 30 days",
  perfect_days: "Perfect habit days",
  longest_streak: "Longest habit streak",
  entries_total: "Journal entries",
};
export function Scorecard(p: WidgetProps) {
  const [data] = createResource(dataVersion, async () => ({ j: await journalStats(), h: await habitSummary() }));
  const view = createMemo(() => {
    const d = data();
    if (!d) return null;
    const { j, h } = d;
    const pct = (x: number | null) => (x == null ? "–" : `${Math.round(x * 100)}%`);
    switch (p.widget.config.metric) {
      case "journal_streak": return { k: "🔥 Journal streak", v: j.streak, u: j.streak === 1 ? "day" : "days", d: j.writtenToday ? `Best: ${j.bestStreak} days` : "Write today to keep it going", go: () => openJournal() };
      case "habits_today": return { k: "◉ Habits today", v: h.todayDone, u: `/${h.todayDue}`, d: h.todayDue && h.todayDone === h.todayDue ? "All done 🎉" : `${h.todayDue - h.todayDone} left`, up: h.todayDone === h.todayDue, go: () => go("habits") };
      case "mood_avg_30": return { k: "🙂 Mood — 30 days", v: j.moodAvg30 ? j.moodAvg30.toFixed(1) : "–", u: "/5", d: j.moodAvg30 ? MOODS[Math.round(j.moodAvg30) - 1] + " on average" : "Log a mood in the journal", go: () => openJournal() };
      case "energy_avg_30": return { k: "⚡ Energy — 30 days", v: j.energyAvg30 ? j.energyAvg30.toFixed(1) : "–", u: "/5", d: "From journal entries", go: () => openJournal() };
      case "habit_rate_30": return { k: "✓ Habit completion — 30d", v: pct(h.rate30), u: "", d: `${h.perfectDays} perfect days this year`, up: (h.rate30 ?? 0) >= 0.7, go: () => go("habits") };
      case "perfect_days": return { k: "★ Perfect habit days", v: h.perfectDays, u: "this year", d: "Every due habit done", go: () => go("habits") };
      case "longest_streak": return { k: "🏆 Longest habit streak", v: h.longestStreak, u: "", d: "Best run of any habit", go: () => go("habits") };
      default: return { k: "✎ Journal entries", v: j.entries, u: "", d: `${j.words.toLocaleString()} words written`, go: () => openJournal() };
    }
  });
  return (
    <Show when={view()}>
      {(v) => (
        <div style={{ display: "flex", "flex-direction": "column", height: "100%" }} onClick={() => !p.editing && v().go()}>
          <span class="k">{v().k}</span>
          <span class="v">{v().v} <small>{v().u}</small></span>
          <span class={`d ${v().up ? "up" : ""}`}>{v().d}</span>
        </div>
      )}
    </Show>
  );
}

// ---------- today's habits ----------
export function HabitsToday(_: WidgetProps) {
  const [data] = createResource(dataVersion, async () => ({ list: await habitList(), sum: await habitSummary() }));
  const rows = createMemo(() => {
    const d = data();
    if (!d) return [];
    const stats = new Map(d.sum.habits.map((s) => [s.id, s]));
    return d.list.filter((h) => !h.archived).map((h) => ({ h, s: stats.get(h.id)! }))
      .filter((r) => r.s)
      .sort((a, b) => Number(b.s.dueToday) - Number(a.s.dueToday));
  });
  const pct = () => (data()?.sum.todayDue ? Math.round((data()!.sum.todayDone / data()!.sum.todayDue) * 100) : 0);
  return (
    <>
      <div class="w-h"><span class="t"><G c="◉" /> Today's habits</span><span class="more">{pct()}%</span></div>
      <div class="prog"><i style={{ width: `${pct()}%` }} /></div>
      <div class="w-body">
        <For each={rows()} fallback={<div class="empty">No habits yet. <a style={{ color: "var(--accent)", cursor: "pointer" }} onClick={() => go("habits", { habit: "__new" })}>Add one</a></div>}>
          {({ h, s }) => (
            <div role="button" tabindex="0" class={`hrow ${s.doneToday ? "done" : ""}`} style={{ "--hc": h.color, opacity: s.dueToday || s.doneToday ? 1 : 0.5 }} onClick={(e) => logHabit(e, h, today(), s.valueToday)}>
              <span class="chk"><G c="✓" /></span>
              <span><Ico v={h.icon} /></span>
              <span class="hn" onDblClick={(e) => { e.stopPropagation(); openHabit(h.id); }}>{h.name}</span>
              <Show when={h.kind !== "check"}><span class="cnt">{s.valueToday}/{h.target} {unitLabel(h)}</span></Show>
              <Show when={h.schedule.type === "per_week"}><span class="cnt">{s.weekDone}/{h.schedule.times} wk</span></Show>
              <span class="st"><G c="🔥" /> {s.streak}</span>
            </div>
          )}
        </For>
      </div>
    </>
  );
}

// ---------- calendar ----------
export function CalendarWidget(_: WidgetProps) {
  const [month, setMonth] = createSignal(today());
  const [marks] = createResource(() => [month(), dataVersion()] as const, async ([m]) => {
    const d = parse(m);
    const from = addDays(`${m.slice(0, 7)}-01`, -7);
    const to = addDays(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-28`, 14);
    return new Set((await api.journalRange(from, to)).filter((p) => p.words > 0 || p.mood).map((p) => p.date));
  });
  return (
    <div class="w-body" style={{ overflow: "hidden" }}>
      <MiniCalendar marks={marks()} onPick={(d) => openCalendar(d)} onMonth={setMonth} />
    </div>
  );
}

// ---------- mood & energy chart ----------
export function ChartWidget(p: WidgetProps) {
  const days = () => Number(p.widget.config.days ?? 30);
  const [points] = createResource(() => [days(), dataVersion()] as const, async ([n]) => {
    const from = addDays(today(), -(n - 1));
    const [j, h] = await Promise.all([api.journalRange(from, today()), api.habitHeatmap(from, today())]);
    const jm = new Map(j.map((x) => [x.date, x]));
    const hm = new Map(h.map((x) => [x.date, x.ratio]));
    return range(from, today()).map<ChartPoint>((d) => ({ date: d, mood: jm.get(d)?.mood ?? null, energy: jm.get(d)?.energy ?? null, habits: hm.get(d) ?? null }));
  });
  return (
    <>
      <div class="w-h">
        <span class="t">{p.widget.config.title || `Mood & energy — last ${days()} days`}</span>
        <span class="more row" style={{ gap: "12px" }}>
          <span><i style={{ display: "inline-block", width: "8px", height: "8px", "border-radius": "2px", background: "var(--rose)", "margin-right": "5px" }} />Mood</span>
          <span><i style={{ display: "inline-block", width: "8px", height: "8px", "border-radius": "2px", background: "var(--teal)", "margin-right": "5px" }} />Energy</span>
          <span><i style={{ display: "inline-block", width: "8px", height: "8px", "border-radius": "2px", background: "var(--line2)", "margin-right": "5px" }} />Habits</span>
        </span>
      </div>
      <div class="w-body" style={{ overflow: "visible" }}><Show when={points()}><MoodChart points={points()!} /></Show></div>
    </>
  );
}

// ---------- year heatmap ----------
export function HeatmapWidget(p: WidgetProps) {
  const [days] = createResource(dataVersion, yearHeat);
  return (
    <>
      <div class="w-h"><span class="t">{p.widget.config.title || "Habit consistency — last 12 months"}</span><span class="more">all habits</span></div>
      <div class="w-body" style={{ overflow: "hidden" }}>
        <Show when={days()}><Heatmap fit days={days()!} onPick={(d) => openJournal(d)} /></Show>
      </div>
      <HeatLegend />
    </>
  );
}

// ---------- recent entries ----------
export function RecentJournal(p: WidgetProps) {
  const [list] = createResource(dataVersion, () => api.journalList(8));
  return (
    <>
      <div class="w-h"><span class="t">{p.widget.config.title || "✎ Recent entries"}</span><a class="more" style={{ cursor: "pointer" }} onClick={() => openJournal()}>Open journal →</a></div>
      <div class="w-body">
        <For each={list()} fallback={<div class="empty">No entries yet</div>}>
          {(e) => (
            <div role="button" tabindex="0" class="li" onClick={() => openJournal(e.date)}>
              <div class="d">{relative(e.date)} <span>{e.mood ? MOODS[e.mood - 1] : ""}</span></div>
              <div class="t">{e.title || "Untitled"}</div>
              <div class="x">{e.excerpt}</div>
            </div>
          )}
        </For>
      </div>
    </>
  );
}

// ---------- note ----------
export function NoteWidget(p: WidgetProps) {
  const [editing, setEditing] = createSignal(false);
  const html = () =>
    (p.widget.config.text ?? "").split(/(\*\*[^*]+\*\*)/).map((part: string) => (part.startsWith("**") ? <b>{part.slice(2, -2)}</b> : part));
  return (
    <>
      <div class="w-h"><span class="t">{p.widget.config.title || "Note"}</span><span class="more">{editing() ? "" : "double-click to edit"}</span></div>
      <div class="w-body note-body" onDblClick={() => setEditing(true)}>
        <Show when={editing()} fallback={<div>{html()}</div>}>
          <textarea
            ref={(el) => queueMicrotask(() => el.focus())}
            value={p.widget.config.text ?? ""}
            onBlur={(e) => { p.update({ ...p.widget.config, text: e.currentTarget.value }); setEditing(false); }}
          />
        </Show>
      </div>
    </>
  );
}

// ---------- notes inbox ----------
export function InboxWidget(p: WidgetProps) {
  const [items] = createResource(dataVersion, () => api.notes("fleeting"));
  return (
    <>
      <div class="w-h"><span class="t">{p.widget.config.title || "📥 Notes inbox"}</span><span class="more">{items()?.length ?? 0} to process</span></div>
      <div class="w-body">
        <For each={items()?.slice(0, 8)} fallback={<div class="empty">Inbox zero ✓</div>}>
          {(n) => (
            <div role="button" tabindex="0" class="li" onClick={() => openNote(n.path, "inbox")}>
              <div class="t">{n.title}</div><Show when={n.excerpt}><div class="x">{n.excerpt}</div></Show>
            </div>
          )}
        </For>
      </div>
      <button class="btn sm" style={{ "margin-top": "6px", "align-self": "flex-start" }} onClick={() => setCaptureOpen(true)}><G c="✦" /> Capture</button>
    </>
  );
}

// ---------- rediscover a random note ----------
export function RandomNoteWidget(p: WidgetProps) {
  const [note, { refetch }] = createResource(dataVersion, () => api.noteRandom());
  return (
    <>
      <div class="w-h"><span class="t">{p.widget.config.title || "✦ Rediscover"}</span><button class="more icon-btn" onClick={refetch} title="Another note"><G c="↻" /></button></div>
      <div class="w-body">
        <Show when={note()} fallback={<div class="empty">Write a few notes and they'll resurface here.</div>}>
          {(n) => (
            <div role="button" tabindex="0" class="li" onClick={() => openNote(n().path)}>
              <div class="t" style={{ "font-family": "var(--serif)", "font-size": "16px" }}>{n().title}</div>
              <div class="x" style={{ "-webkit-line-clamp": 4 }}>{n().excerpt}</div>
            </div>
          )}
        </Show>
      </div>
    </>
  );
}

// ---------- upcoming events ----------
export function UpcomingWidget(p: WidgetProps) {
  const days = () => Number(p.widget.config.days ?? 7);
  const [evs] = createResource(() => [days(), dataVersion()] as const, ([n]) => api.calEvents(today(), addDays(today(), n - 1)));
  const grouped = createMemo(() => {
    const m = new Map<string, any[]>();
    for (const e of (evs() ?? []).filter((x) => x.layer !== "journal")) {
      const d = e.date < today() ? today() : e.date; // multi-day events that started earlier
      if (!m.has(d)) m.set(d, []);
      m.get(d)!.push(e);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  });
  return (
    <>
      <div class="w-h"><span class="t">{p.widget.config.title || `▦ Next ${days()} days`}</span><a class="more" style={{ cursor: "pointer" }} onClick={() => openCalendar()}>Calendar →</a></div>
      <div class="w-body">
        <For each={grouped()} fallback={<div class="empty">Nothing scheduled</div>}>
          {([d, list]) => (
            <>
              <div class="agenda-day">{relative(d)}</div>
              <For each={list}>
                {(e) => (
                  <div class="agenda-ev" onClick={() => (e.layer.startsWith("record:") && e.path ? openCollection(e.layer.split(":")[1], e.path) : openCalendar(e.date))}>
                    <i style={{ background: e.color }} /><span class="tm">{e.allDay ? "all day" : e.start}</span><span>{e.title}</span>
                  </div>
                )}
              </For>
            </>
          )}
        </For>
      </div>
    </>
  );
}

// ---------- to-do (the same list as the Calendar's To-do pane, from Tasks.md) ----------
export function TodoWidget(p: WidgetProps) {
  return <TasksPane day={today()} widget={{ title: p.widget.config.title, editing: p.editing }} />;
}
