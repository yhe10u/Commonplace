// The filters above the note list: search by words or meaning, by year/month/week, and by tags.
import { createResource, createSignal } from "solid-js";
import { api, type Note, type NoteKind, type NoteSummary } from "../../lib/api";
import { addDays, isoWeek, MONTHS, parse, shortDate, today, weekStart, ymd } from "../../lib/dates";
import { dataVersion, fail } from "../../lib/store";
import { layout } from "./model";

export function useNoteFilters(note: () => Note | null, kindFilter: () => NoteKind | undefined) {
  const { shown } = layout;
  const [query, setQuery] = createSignal("");
  const [mode, setMode] = createSignal<"words" | "meaning">("words");
  const [period, setPeriod] = createSignal<"any" | "year" | "month" | "week">("any");
  const [anchor, setAnchor] = createSignal(today());
  const [tagsOn, setTagsOn] = createSignal<string[]>([]);
  const [allTags, setAllTags] = createSignal(false);
  const [tagList] = createResource(dataVersion, () => api.notesTags());
  const span = (): { from?: string; to?: string; label: string } => {
    const a = anchor();
    const y = a.slice(0, 4);
    switch (period()) {
      case "year": return { from: `${y}-01-01`, to: `${y}-12-31`, label: y };
      case "month": { const m = a.slice(0, 7); return { from: `${m}-01`, to: addDays(addDays(`${m}-01`, 31).slice(0, 7) + "-01", -1), label: `${MONTHS[parse(a).getMonth()]} ${y}` }; }
      case "week": { const s = weekStart(a); return { from: s, to: addDays(s, 6), label: `Week ${isoWeek(a)} — ${shortDate(s).replace(/^\w+, /, "")} – ${shortDate(addDays(s, 6)).replace(/^\w+, /, "")}, ${s.slice(0, 4)}` }; }
      default: return { label: "" };
    }
  };
  const stepPeriod = (n: number) => {
    const a = parse(anchor());
    if (period() === "year") a.setFullYear(a.getFullYear() + n);
    else if (period() === "month") { a.setDate(1); a.setMonth(a.getMonth() + n); }
    else a.setDate(a.getDate() + 7 * n);
    setAnchor(ymd(a));
  };
  const pickPeriod = (p: "any" | "year" | "month" | "week") => { setPeriod(p); setAnchor(note()?.created || today()); };
  const toggleTag = (t: string) => setTagsOn(tagsOn().includes(t) ? tagsOn().filter((x) => x !== t) : [...tagsOn(), t]);
  const filtering = () => shown("find") && (query().trim().length >= 2 || period() !== "any" || tagsOn().length > 0);
  const clearFilters = () => { setQuery(""); setPeriod("any"); setTagsOn([]); };
  const visibleTags = () => {
    const all = tagList() ?? [];
    const top = allTags() ? all : all.slice(0, 8);
    // a chosen tag stays visible even when it isn't among the top ones
    return top.concat(tagsOn().filter((t) => !top.some(([x]) => x === t)).map((t) => [t, 0] as [string, number]));
  };
  const [found] = createResource(
    () => (filtering() ? { q: query().trim(), m: mode(), ...span(), tags: tagsOn(), kind: kindFilter(), v: dataVersion() } : null),
    (f): Promise<NoteSummary[]> => (async () => {
      const rest = { from: f.from, to: f.to, tags: f.tags, kind: f.kind };
      if (f.m === "meaning" && f.q.length >= 2) {
        const [hits, allowed] = await Promise.all([api.ideasSearch(f.q, "note"), api.notesFind(rest)]);
        const byPath = new Map(allowed.map((n) => [n.path, n]));
        return hits.flatMap((h) => { const n = byPath.get(h.path); return n ? [{ ...n, excerpt: `«${h.then}»` }] : []; });
      }
      return api.notesFind({ query: f.q.length >= 2 ? f.q : "", ...rest });
    })().catch((e) => { fail(e); return [] as NoteSummary[]; }),
  );
  return { query, setQuery, mode, setMode, period, setPeriod, anchor, setAnchor, tagsOn, setTagsOn, allTags, setAllTags, tagList, span, stepPeriod, pickPeriod, toggleTag, filtering, clearFilters, visibleTags, found };
}
