// View logic shared by the collection screen and the dashboard widgets:
// filtering, sorting, grouping and formatting record values.
import type { Field, Filter, Module, RecordData, TotalKind, View } from "./api";
import { addDays, MONTHS, today, weekStart } from "./dates";
import { convertFileSrc } from "@tauri-apps/api/core";
import { vault } from "./store";

export const FIELD_TYPES: { type: Field["type"]; label: string; icon: string; hint: string }[] = [
  { type: "text", label: "Text", icon: "Aa", hint: "A short line of text" },
  { type: "number", label: "Number", icon: "#", hint: "Pages, minutes, price…" },
  { type: "status", label: "Status", icon: "◐", hint: "One stage, shown as a board column" },
  { type: "select", label: "Select", icon: "▾", hint: "Pick one option" },
  { type: "multi_select", label: "Multi-select", icon: "☰", hint: "Pick several tags" },
  { type: "date", label: "Date", icon: "📅", hint: "A day" },
  { type: "rating", label: "Rating", icon: "★", hint: "1 to 5 stars" },
  { type: "checkbox", label: "Checkbox", icon: "☑", hint: "Yes or no" },
  { type: "url", label: "Link / image", icon: "🔗", hint: "A web address; image links become covers" },
  { type: "relation", label: "Relation", icon: "↔", hint: "Links to notes, records, days or habits" },
];
export const OPTION_COLORS = ["#9b9aa2", "#7aa7e8", "#7cc79a", "#e8a25c", "#e87a8f", "#a98ae8", "#5cc8c0", "#e2b93b"];
export const isChoice = (f?: Field) => !!f && (f.type === "select" || f.type === "status" || f.type === "multi_select");

/** Where a record sits inside its collection's folder: the built-in "Folder" field. */
export const FOLDER_KEY = "@folder";
export const FOLDER_FIELD: Field = { key: FOLDER_KEY, name: "Folder", type: "text" };
/** "Fiction/Fantasy" for Books/Fiction/Fantasy/Dune.md; "" for the top level. */
export const folderOf = (r: RecordData) => r.path.split("/").slice(1, -1).join("/");

export const fieldOf = (m: Module | undefined, key?: string) => (key === FOLDER_KEY ? FOLDER_FIELD : m?.fields.find((f) => f.key === key));
export const optionColor = (f: Field | undefined, value: string) =>
  f?.options?.find((o) => o.value === value)?.color || "#9b9aa2";

/** Plain text form of a value, for search and sorting. */
export const asText = (v: any): string =>
  v == null ? "" : Array.isArray(v) ? v.map(asText).join(", ") : typeof v === "string" ? v.replace(/\[\[([^\]|]+)(\|[^\]]*)?\]\]/g, "$1") : String(v);

/** `[[Title]]` strings in a relation value → titles. */
export const linkTitles = (v: any): string[] =>
  (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x).replace(/^\[\[|\]\]$/g, "").split("|")[0]).filter(Boolean);

export const valueOf = (r: RecordData, key: string) => (key === "title" ? r.title : key === "updated" ? r.updated : key === FOLDER_KEY ? folderOf(r) : r.values[key]);

export function matches(r: RecordData, f: Filter): boolean {
  const v = valueOf(r, f.field);
  const empty = v == null || v === "" || (Array.isArray(v) && !v.length) || v === false;
  switch (f.op) {
    case "empty": return empty;
    case "not_empty": return !empty;
    case "is": return Array.isArray(v) ? v.map(String).includes(String(f.value)) : String(v ?? "") === String(f.value ?? "");
    case "is_not": return Array.isArray(v) ? !v.map(String).includes(String(f.value)) : String(v ?? "") !== String(f.value ?? "");
    case "contains": return asText(v).toLowerCase().includes(String(f.value ?? "").toLowerCase());
    case "gt": return Number(v) > Number(f.value);
    case "lt": return Number(v) < Number(f.value);
    case "this_week": case "this_month": case "this_year": case "before_today": case "from_today": {
      const d = typeof v === "string" ? v.slice(0, 10) : "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
      const t = today();
      if (f.op === "before_today") return d < t;
      if (f.op === "from_today") return d >= t;
      if (f.op === "this_month") return d.slice(0, 7) === t.slice(0, 7);
      if (f.op === "this_year") return d.slice(0, 4) === t.slice(0, 4);
      const start = weekStart(t);
      return d >= start && d <= addDays(start, 6);
    }
    default: return true;
  }
}

/** Filter ops that need no value. */
export const NO_VALUE_OPS = ["empty", "not_empty", "this_week", "this_month", "this_year", "before_today", "from_today"];

// ---------- totals ----------
export const TOTALS: { id: TotalKind; label: string; numeric: boolean }[] = [
  { id: "sum", label: "Sum", numeric: true },
  { id: "avg", label: "Average", numeric: true },
  { id: "min", label: "Smallest", numeric: true },
  { id: "max", label: "Largest", numeric: true },
  { id: "count", label: "Count filled", numeric: false },
];
export const numericField = (f?: Field) => !!f && (f.type === "number" || f.type === "rating");

/** One column's total over some records (null when there is nothing to add up). */
export function total(records: RecordData[], key: string, how: TotalKind): number | null {
  const vals = records.map((r) => valueOf(r, key));
  if (how === "count") return vals.filter((v) => v != null && v !== "" && v !== false && !(Array.isArray(v) && !v.length)).length;
  const nums = vals.map((v) => (v == null || v === "" ? NaN : Number(v))).filter((n) => !Number.isNaN(n));
  if (!nums.length) return null;
  if (how === "sum") return nums.reduce((a, b) => a + b, 0);
  if (how === "avg") return nums.reduce((a, b) => a + b, 0) / nums.length;
  return how === "min" ? Math.min(...nums) : Math.max(...nums);
}
export const fmtTotal = (n: number | null, how: TotalKind) =>
  n == null ? "–" : n.toLocaleString(undefined, { maximumFractionDigits: how === "count" ? 0 : 2 });
const SHORT: Record<TotalKind, string> = { sum: "Sum", avg: "Avg", min: "Min", max: "Max", count: "Count" };
export const totalLabel = (how: TotalKind) => SHORT[how];

/** Table row groups: by month for a date field, else by option like a board. */
export function rowGroups(m: Module, view: View, records: RecordData[]): { label: string; color?: string; items: RecordData[] }[] {
  const f = fieldOf(m, view.groupBy);
  if (!f) return [{ label: "", items: records }];
  if (f.key === FOLDER_KEY) {
    const by = new Map<string, RecordData[]>();
    for (const r of records) by.set(folderOf(r), [...(by.get(folderOf(r)) ?? []), r]);
    return [...by.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.toLowerCase().localeCompare(b.toLowerCase()))).map(([k, items]) => ({ label: k || "Top level", items }));
  }
  if (f.type === "date") {
    const by = new Map<string, RecordData[]>();
    for (const r of records) {
      const v = valueOf(r, f.key);
      const k = typeof v === "string" && /^\d{4}-\d{2}/.test(v) ? v.slice(0, 7) : "";
      by.set(k, [...(by.get(k) ?? []), r]);
    }
    return [...by.entries()]
      .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : b.localeCompare(a)))
      .map(([k, items]) => ({ label: k ? `${MONTHS[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}` : `No ${f.name.toLowerCase()}`, items }));
  }
  return groups(m, view, records).map((g) => ({ label: g.value ?? `No ${f.name.toLowerCase()}`, color: g.value ? g.color : undefined, items: g.items }));
}

/** Records for a view: filters, free-text search, then sort. */
export function applyView(m: Module, view: View | undefined, records: RecordData[], search = ""): RecordData[] {
  let out = records.filter((r) => (view?.filters ?? []).every((f) => matches(r, f)));
  const q = search.trim().toLowerCase();
  if (q) out = out.filter((r) => r.title.toLowerCase().includes(q) || Object.values(r.values).some((v) => asText(v).toLowerCase().includes(q)));
  const key = view?.sortBy;
  if (key) {
    const f = fieldOf(m, key);
    const order = isChoice(f) ? new Map((f!.options ?? []).map((o, i) => [o.value, i])) : null;
    const val = (r: RecordData) => {
      const v = valueOf(r, key);
      if (order) return order.get(Array.isArray(v) ? v[0] : v) ?? 999;
      if (f?.type === "number" || f?.type === "rating" || key === "updated") return v == null || v === "" ? null : Number(v);
      if (f?.type === "checkbox") return v ? 1 : 0;
      return asText(v).toLowerCase() || null;
    };
    out = [...out].sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1; // empty values last either way
      if (y == null) return -1;
      const c = x < y ? -1 : x > y ? 1 : 0;
      return view?.sortDesc ? -c : c;
    });
  }
  return out;
}

/** Board columns: each option of the group field, then "No value". */
export function groups(m: Module, view: View, records: RecordData[]) {
  const f = fieldOf(m, view.groupBy);
  const cols = (f?.options ?? []).map((o) => ({ value: o.value as string | null, color: o.color, items: [] as RecordData[] }));
  const none = { value: null as string | null, color: "#9b9aa2", items: [] as RecordData[] };
  for (const r of records) {
    const v = valueOf(r, view.groupBy ?? "");
    const first = Array.isArray(v) ? v[0] : v;
    const col = cols.find((c) => c.value === first);
    (col ?? none).items.push(r);
  }
  return none.items.length || !cols.length ? [...cols, none] : cols;
}

/** Fields a view shows (all if the view doesn't pick). */
export const viewFields = (m: Module, view?: View) =>
  view?.fields?.length ? view.fields.map((k) => fieldOf(m, k)).filter((f): f is Field => !!f) : m.fields;

const IMG = /\.(png|jpe?g|webp|gif|avif)(\?.*)?$/i;
/** A web image address, or an image file inside the vault (e.g. a downloaded cover). */
/** A url field meant to hold a picture: Cover, Poster, Photo, Image, Art… */
export const isCoverField = (f?: Field) => !!f && f.type === "url" && /cover|poster|photo|image|picture|art|thumb|banner/i.test(`${f.key} ${f.name}`);
/** The field a collection's records take their picture from: a gallery's cover, else the first cover-like url field. */
export const coverFieldOf = (m: Module, view?: View) =>
  fieldOf(m, view?.cover) ?? m.views.map((v) => fieldOf(m, v.cover)).find(Boolean) ?? m.fields.find(isCoverField);
/** Should this value be drawn as a picture? Image addresses always; any web address in a cover field
 *  (many image links, like Google's or Amazon's, have no .jpg at the end). */
export const showsImage = (f: Field | undefined, v: any) =>
  isImageUrl(v) || (isCoverField(f) && typeof v === "string" && /^https?:\/\/\S+$/i.test(v.trim()));
export const isImageUrl = (s: any) =>
  typeof s === "string" && IMG.test(s) && (/^https?:\/\//i.test(s) || !s.includes("://"));
/** Something an <img> can load: web addresses as is, vault files through Tauri's asset protocol. */
export const imageSrc = (s: string) => {
  if (/^https?:\/\//i.test(s)) return s;
  const root = vault()?.path ?? "";
  return convertFileSrc(s.startsWith("/") ? s : `${root}/${s}`);
};
export const uid = () => Math.random().toString(36).slice(2, 8);
