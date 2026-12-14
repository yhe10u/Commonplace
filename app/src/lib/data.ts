// Several widgets ask for the same data; share one request per data version.
import { api } from "./api";
import { addDays, today } from "./dates";
import { dataVersion } from "./store";

const cache = new Map<string, { v: number; p: Promise<unknown> }>();
export function shared<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const v = dataVersion();
  const hit = cache.get(key);
  if (hit && hit.v === v) return hit.p as Promise<T>;
  const p = fn();
  cache.set(key, { v, p });
  p.catch(() => cache.delete(key));
  return p;
}

export const habitSummary = () => shared(`hs:${today()}`, () => api.habitSummary(today()));
export const habitList = () => shared("habits", () => api.habits());
export const journalStats = () => shared(`js:${today()}`, () => api.journalStats(today()));
export const todayEntry = () => shared(`je:${today()}`, () => api.journalGet(today()));
export const yearHeat = () => shared(`heat:${today()}`, () => api.habitHeatmap(addDays(today(), -363), today()));
