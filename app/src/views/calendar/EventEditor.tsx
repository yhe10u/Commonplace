// The event editor: title, time, repeat rule, calendar, place and notes.
import { createEffect, createResource, createSignal, For, on, Show } from "solid-js";
import { api, type CalEvent } from "../../lib/api";
import { DAYS, shortDate, wd } from "../../lib/dates";
import { bump, fail, followLink, toast } from "../../lib/store";
import { Modal } from "../../components/ui";
import { ask } from "../../components/Dialog";
import { G } from "../../components/Icon";
import { tabIndent } from "../../lib/tabIndent";
import { COLORS, newCalendar } from "./Settings";

// ---------- event editor ----------
const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
interface RepeatState { freq: "" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"; days: string[]; until: string; interval: number; raw?: string }
const parseRepeat = (r?: string): RepeatState => {
  if (!r) return { freq: "", days: [], until: "", interval: 1 };
  const parts = Object.fromEntries(r.split(";").map((p) => p.split("=") as [string, string]));
  const until = parts.UNTIL ? `${parts.UNTIL.slice(0, 4)}-${parts.UNTIL.slice(4, 6)}-${parts.UNTIL.slice(6, 8)}` : "";
  return { freq: parts.FREQ as RepeatState["freq"], days: parts.BYDAY ? parts.BYDAY.split(",") : [], until, interval: Number(parts.INTERVAL ?? 1), raw: parts.COUNT || Object.keys(parts).some((k) => !["FREQ", "INTERVAL", "BYDAY", "UNTIL", "WKST"].includes(k)) || /\d/.test(parts.BYDAY ?? "") ? r : undefined };
};
const buildRepeat = (s: RepeatState) => {
  if (!s.freq) return "";
  if (s.raw) return s.raw; // keep rules this editor can't show (e.g. COUNT) as they were
  let r = `FREQ=${s.freq}`;
  if (s.interval > 1) r += `;INTERVAL=${s.interval}`;
  if (s.freq === "WEEKLY" && s.days.length) r += `;BYDAY=${WEEKDAY_CODES.filter((d) => s.days.includes(d)).join(",")}`;
  if (s.until) r += `;UNTIL=${s.until.replace(/-/g, "")}`;
  return r;
};

export function EventEditor(p: { ev?: CalEvent; draft?: Partial<CalEvent>; onClose: () => void }) {
  const [cfg, { refetch: refetchCfg }] = createResource(() => api.calConfig());
  const [e, setE] = createSignal<Partial<CalEvent>>({ title: "", allDay: false, calendar: "", location: "", notes: "", ...p.draft, ...(p.ev ?? {}) });
  const [rep, setRep] = createSignal<RepeatState>(parseRepeat(p.ev?.repeat));
  const [untilOpen, setUntilOpen] = createSignal(false);
  const [endOpen, setEndOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const occurrence = p.ev?.date;
  const set = (patch: Partial<CalEvent>) => setE({ ...e(), ...patch });
  // existing local events: load notes and the series' first date from the file
  if (p.ev?.path && !p.ev.readOnly) {
    api.eventGet(p.ev.path).then((full) => { setE({ ...e(), ...full, date: full.date }); setRep(parseRepeat(full.repeat)); }).catch(fail);
  }
  createEffect(on(cfg, (c) => { if (c && !e().calendar) set({ calendar: c.calendars[0]?.name ?? "" }); }));
  const ro = () => !!p.ev?.readOnly;

  const save = async () => {
    const v = e();
    if (!v.title?.trim()) return toast("Give the event a title");
    if (!v.allDay && v.start && v.end && v.end <= v.start && !v.endDate) return toast("The end time is before the start time");
    setBusy(true);
    try {
      await api.eventSave({ ...v, title: v.title!.trim(), date: v.date!, repeat: buildRepeat(rep()), endDate: v.endDate || undefined } as CalEvent);
      bump();
      p.onClose();
    } catch (err) { fail(err); } finally { setBusy(false); }
  };
  const remove = async () => {
    const v = e();
    if (!v.path) return;
    if (v.repeat && occurrence) {
      const only = await ask({ title: `Delete “${v.title}”?`, message: "This event repeats. Skip just this one, or delete every occurrence?", ok: `Skip ${shortDate(occurrence)} only` });
      if (only) { await api.eventSkip(v.path, occurrence).catch(fail); bump(); return p.onClose(); }
      if (!(await ask({ title: "Delete every occurrence?", message: "The event file moves to your vault's .commonplace/trash folder.", ok: "Delete all", danger: true }))) return;
    } else if (!(await ask({ title: `Delete “${v.title}”?`, message: "The event file moves to your vault's .commonplace/trash folder.", ok: "Delete", danger: true }))) return;
    try { await api.eventDelete(v.path); bump(); p.onClose(); } catch (err) { fail(err); }
  };
  const color = () => cfg()?.calendars.find((c) => c.name === e().calendar)?.color ?? "var(--data, var(--accent))";

  return (
    <Modal title={<><span class="cdot" style={{ background: ro() ? p.ev!.color : e().color || color() }} />{ro() ? p.ev!.title : p.ev ? "Edit event" : "New event"}</>} onClose={p.onClose} width={480}>
      <Show when={!ro()} fallback={
        <div class="ro-event">
          <p><b>{shortDate(p.ev!.date)}</b>{p.ev!.endDate ? ` – ${shortDate(p.ev!.endDate)}` : ""} {p.ev!.allDay ? "— all day" : `— ${p.ev!.start} – ${p.ev!.end}`}</p>
          <Show when={p.ev!.location}><p class="muted">📍 {p.ev!.location}</p></Show>
          <p class="faint">From {p.ev!.calendar}{p.ev!.recurring ? " — repeats" : ""}. Subscribed calendars are read-only here; change the event in Google Calendar (or wherever it comes from).</p>
          <div class="foot">
            <button class="btn" onClick={() => { navigator.clipboard.writeText(`${p.ev!.title} — ${shortDate(p.ev!.date)} ${p.ev!.start ?? ""}`); toast("Copied"); }}>Copy</button>
            <button class="btn pri spacer" onClick={() => { followLink(p.ev!.date); p.onClose(); }}>Open that day's journal</button>
          </div>
        </div>
      }>
        <input class="title-input" style={{ "font-size": "22px", margin: "0 0 12px" }} placeholder="Event title" value={e().title ?? ""} onInput={(x) => set({ title: x.currentTarget.value })}
          ref={(el) => !p.ev && queueMicrotask(() => el.focus())} onKeyDown={(x) => x.key === "Enter" && save()} />
        <div class="row" style={{ "margin-bottom": "10px", "flex-wrap": "wrap" }}>
          <input class="input" type="date" style={{ width: "150px" }} value={e().date ?? ""} onInput={(x) => set({ date: x.currentTarget.value })} />
          <Show when={!e().allDay}>
            <input class="input" type="time" style={{ width: "110px" }} value={e().start ?? "09:00"} onInput={(x) => set({ start: x.currentTarget.value })} />
            <span class="faint">to</span>
            <input class="input" type="time" style={{ width: "110px" }} value={e().end ?? "10:00"} onInput={(x) => set({ end: x.currentTarget.value })} />
          </Show>
          <label class="check" style={{ margin: 0 }}><input type="checkbox" checked={!!e().allDay} onChange={(x) => set({ allDay: x.currentTarget.checked, start: x.currentTarget.checked ? undefined : e().start ?? "09:00", end: x.currentTarget.checked ? undefined : e().end ?? "10:00" })} /> All day</label>
        </div>
        <Show when={e().allDay}>
          <div class="row" style={{ "margin-bottom": "10px" }}>
            <span class="faint" style={{ "font-size": "12px" }}>Ends</span>
            <Show when={e().endDate || endOpen()} fallback={<button class="btn sm ghost" onClick={() => setEndOpen(true)}>same day — ＋ end date</button>}>
              <input class="input" type="date" style={{ width: "150px" }} value={e().endDate ?? ""} min={e().date} onInput={(x) => set({ endDate: x.currentTarget.value || undefined })} />
              <button class="icon-btn" title="Single day" onClick={() => { set({ endDate: undefined }); setEndOpen(false); }}><G c="✕" /></button>
            </Show>
            <span class="faint" style={{ "font-size": "11.5px" }}>for trips and multi-day events</span>
          </div>
        </Show>
        <div class="field"><span>Repeat</span>
          <div class="row" style={{ "flex-wrap": "wrap" }}>
            <select class="input" style={{ width: "150px" }} value={rep().freq} onChange={(x) => setRep({ ...rep(), raw: undefined, freq: x.currentTarget.value as RepeatState["freq"], days: x.currentTarget.value === "WEEKLY" && !rep().days.length && e().date ? [WEEKDAY_CODES[wd(e().date!)]] : rep().days })}>
              <option value="">Doesn't repeat</option><option value="DAILY">Every day</option><option value="WEEKLY">Every week</option><option value="MONTHLY">Every month</option><option value="YEARLY">Every year</option>
            </select>
            <Show when={rep().freq}>
              <span class="faint" style={{ "font-size": "12px" }}>until</span>
              <Show when={rep().until || untilOpen()} fallback={<button class="btn sm ghost" onClick={() => setUntilOpen(true)}>no end — ＋ set end date</button>}>
                <input class="input" type="date" style={{ width: "150px" }} value={rep().until} min={e().date}
                  ref={(el) => !rep().until && queueMicrotask(() => { el.focus(); try { el.showPicker?.(); } catch {} })}
                  onInput={(x) => setRep({ ...rep(), raw: undefined, until: x.currentTarget.value })}
                  onBlur={() => !rep().until && setUntilOpen(false)} />
                <button class="icon-btn" title="No end date" onClick={() => { setRep({ ...rep(), raw: undefined, until: "" }); setUntilOpen(false); }}><G c="✕" /></button>
              </Show>
            </Show>
          </div>
          <Show when={rep().freq === "WEEKLY"}>
            <div class="days-row" style={{ "margin-top": "6px" }}>
              <For each={WEEKDAY_CODES}>{(c, i) => <button class={rep().days.includes(c) ? "on" : ""} onClick={() => setRep({ ...rep(), raw: undefined, days: rep().days.includes(c) ? rep().days.filter((x) => x !== c) : [...rep().days, c] })}>{DAYS[i()]}</button>}</For>
            </div>
          </Show>
          <Show when={rep().raw}><small class="faint">Repeats with a rule this editor can't show ({rep().raw}). It's kept as is unless you change it.</small></Show>
        </div>
        <div class="row" style={{ "margin-bottom": "12px" }}>
          <label class="field grow" style={{ margin: 0 }}><span>Calendar</span>
            <select value={e().calendar ?? ""} onChange={async (x) => {
              const v = x.currentTarget.value;
              if (v !== "__new") return set({ calendar: v });
              x.currentTarget.value = e().calendar ?? "";
              const name = await newCalendar();
              if (name) { await refetchCfg(); set({ calendar: name }); }
            }}>
              <For each={cfg()?.calendars}>{(c) => <option value={c.name}>{c.name}</option>}</For>
              <option value="__new">＋ New calendar…</option>
            </select>
          </label>
          <label class="field grow" style={{ margin: 0 }}><span>Location</span><input value={e().location ?? ""} placeholder="Optional" onInput={(x) => set({ location: x.currentTarget.value })} /></label>
        </div>
        <div class="field"><span>Color</span>
          <div class="ev-colors">
            <button class="ev-sw cal" classList={{ on: !e().color }} style={{ "--c": color() }} title={`Same as ${e().calendar || "its calendar"}`} onClick={() => set({ color: "" })}><i />{e().calendar || "Calendar"}</button>
            <For each={COLORS}>{(c) => <button class="ev-sw" classList={{ on: e().color === c }} style={{ "--c": c }} title={c} aria-label={`Color ${c}`} onClick={() => set({ color: c })}><i /></button>}</For>
          </div>
        </div>
        <label class="field"><span>Notes</span><textarea class="notes-area" style={{ "min-height": "70px" }} value={e().notes ?? ""} onKeyDown={tabIndent} onInput={(x) => set({ notes: x.currentTarget.value })} placeholder="Markdown. Type [[ in the file to link notes." /></label>
        <div class="foot">
          <Show when={e().path}><button class="btn danger" onClick={remove}>Delete</button><button class="btn ghost" onClick={() => api.reveal(e().path!)}>Show file</button></Show>
          <button class="btn spacer" onClick={p.onClose}>Cancel</button>
          <button class="btn pri" disabled={busy()} onClick={save}>{p.ev ? "Save" : "Add event"}</button>
        </div>
      </Show>
    </Modal>
  );
}
