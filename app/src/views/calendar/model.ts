// Shared pieces of the Calendar: which panes are on, the saved layout choices, the timeline's
// hour maths, and the handle (CalCtx) that the panes use to reach the Calendar's data and actions.
import type { Accessor, Setter } from "solid-js";
import type { CalEvent } from "../../lib/api";
import type { api } from "../../lib/api";
import { pad } from "../../lib/dates";

export type Pane = "year" | "month" | "week" | "day";
export interface Prefs { on: Record<Pane, boolean>; tasks?: boolean; collections?: boolean; hidden: string[]; yearColor: "habits" | "mood" | "events"; saved: { name: string; panes: Pane[] }[] }
export const PRESETS: { name: string; panes: Pane[] }[] = [
  { name: "Everything", panes: ["year", "month", "week", "day"] },
  { name: "Planning", panes: ["year", "month"] },
  { name: "Month, week & day", panes: ["month", "week", "day"] },
  { name: "Weekly review", panes: ["month", "week"] },
  { name: "Focus", panes: ["week", "day"] },
  { name: "Month + Day", panes: ["month", "day"] },
  { name: "Today", panes: ["day"] },
];
export const PREFS_KEY = "cp-calendar";
export const loadPrefs = (): Prefs => {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "");
    if (p?.on) return { hidden: [], yearColor: "habits", saved: [], ...p };
  } catch {}
  return { on: { year: false, month: true, week: true, day: true }, hidden: [], yearColor: "habits", saved: [] };
};

export const H0 = 0, H1 = 24, RH = 40; // timeline hours and row height
export const toH = (t?: string) => { if (!t) return 0; const [h, m] = t.split(":").map(Number); return h + m / 60; };
export const fmtH = (h: number) => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); return `${(hh % 12) || 12}${mm ? ":" + String(mm).padStart(2, "0") : ""}${hh < 12 ? "a" : "p"}`; };
/** Hour label for the timeline's side, e.g. "9 AM", "12 PM". */
export const hourLabel = (h: number) => `${(h % 12) || 12} ${h < 12 || h === 24 ? "AM" : "PM"}`;
export const hhmm = (h: number) => `${pad(Math.floor(h) % 24)}:${pad(Math.round((h % 1) * 60))}`;
export const nowH = () => { const d = new Date(); return d.getHours() + d.getMinutes() / 60; };

/** What a pane needs from the Calendar: the selected day, the visible events and the actions on them. */
export interface CalCtx {
  sel: () => string;
  select: (d: string) => void;
  prefs: Accessor<Prefs>;
  setPrefs: (p: Prefs) => void;
  toggle: (p: Pane) => void;
  paneStyle: (p: Pane) => Record<string, string>;
  byDate: () => Map<string, CalEvent[]>;
  heat: () => Map<string, number | null>;
  moods: () => Awaited<ReturnType<typeof api.journalRange>> | undefined;
  openEvent: (e: CalEvent) => void;
  newEvent: (date: string, start?: number) => void;
  dragDay: (pe: PointerEvent, e: CalEvent) => void;
  moveTo: (e: CalEvent, date: string, startH?: number) => Promise<void>;
  movable: (e: CalEvent) => boolean;
  cantMove: (e: CalEvent) => void;
  editing: Accessor<{ ev?: CalEvent; draft?: Partial<CalEvent> } | null>;
  setEditing: Setter<{ ev?: CalEvent; draft?: Partial<CalEvent> } | null>;
}
