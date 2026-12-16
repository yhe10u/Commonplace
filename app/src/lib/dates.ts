// Local-date helpers. Dates travel as "YYYY-MM-DD" strings in local time.

export const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parse = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const today = () => ymd(new Date());
export const addDays = (s: string, n: number) => {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
/** Monday-based weekday 0..6 */
export const wd = (s: string) => (parse(s).getDay() + 6) % 7;
export const weekStart = (s: string) => addDays(s, -wd(s));
export const sameMonth = (a: string, b: string) => a.slice(0, 7) === b.slice(0, 7);

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const longDate = (s: string) =>
  parse(s).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
export const shortDate = (s: string) =>
  parse(s).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
export const monthTitle = (s: string) => `${MONTHS[parse(s).getMonth()]} ${parse(s).getFullYear()}`;
export const isoWeek = (s: string) => {
  const d = parse(s);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const jan4 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d.getTime() - jan4.getTime()) / 864e5 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
};
export const relative = (s: string) => {
  const diff = Math.round((parse(today()).getTime() - parse(s).getTime()) / 864e5);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff === -1) return "Tomorrow";
  if (diff > 1 && diff < 7) return `${diff} days ago`;
  return shortDate(s);
};

/** "Dec 14, 2025" (the year only when it isn't this year: "Mon, Dec 14") */
export const dateWithYear = (s: string) =>
  s.slice(0, 4) === today().slice(0, 4) ? shortDate(s) : parse(s).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
/** How far `s` is from `from`, in words: "3 months earlier", "2 years later". */
export const distance = (s: string, from: string) => {
  const days = Math.round((parse(from).getTime() - parse(s).getTime()) / 864e5);
  const a = Math.abs(days);
  const dir = days >= 0 ? "earlier" : "later";
  if (a < 1) return "same day";
  if (a < 14) return `${a} day${a === 1 ? "" : "s"} ${dir}`;
  if (a < 60) return `${Math.round(a / 7)} weeks ${dir}`;
  if (a < 365) return `${Math.round(a / 30.4)} months ${dir}`;
  const y = a / 365.25;
  return `${y < 1.5 ? "a year" : `${Math.round(y)} years`} ${dir}`;
};

/** 6x7 grid of dates for a month view, Monday first. */
export const monthGrid = (anyDay: string) => {
  const d = parse(anyDay);
  const first = ymd(new Date(d.getFullYear(), d.getMonth(), 1));
  const start = addDays(first, -wd(first));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
};

export const greeting = () => {
  const h = new Date().getHours();
  return h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

export const MOODS = ["😞", "😕", "😐", "🙂", "😄"];
export const MOOD_LABELS = ["Awful", "Meh", "Okay", "Good", "Great"];
