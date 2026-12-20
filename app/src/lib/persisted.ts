// Preferences kept per Mac in localStorage. Each helper returns a signal and a setter that also
// saves, so a value is read once at start-up and written whenever it changes. The stored text
// formats are the ones the app has always used, so nothing saved earlier is lost.
import { type Accessor, createSignal } from "solid-js";

type Setter<T> = (v: T) => void;
/** The signal, a setter that saves, and a setter that only changes what is on screen (for drags). */
type Persisted<T> = [get: Accessor<T>, set: Setter<T>, preview: Setter<T>];

const load = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const save = (key: string, text: string) => { try { localStorage.setItem(key, text); } catch { /* storage full or blocked: keep the value for this session only */ } };

/** The general form: `parse` turns saved text into a value (or undefined to use the fallback). */
export function persisted<T>(key: string, fallback: T, parse: (raw: string) => T | undefined, format: (v: T) => string): Persisted<T> {
  const raw = load(key);
  const [get, set] = createSignal<T>((raw === null ? undefined : parse(raw)) ?? fallback);
  return [get, (v) => { save(key, format(v)); set(() => v); }, (v) => set(() => v)];
}

/** One of a fixed list of words, such as a theme name or a size. */
export const persistedChoice = <T extends string>(key: string, choices: readonly T[], fallback: T) =>
  persisted<T>(key, fallback, (r) => choices.find((c) => c === r), (v) => v);

/** A free word with no fixed list, such as an icon pack name. */
export const persistedText = (key: string, fallback: string) =>
  persisted<string>(key, fallback, (r) => r || undefined, (v) => v);

/** On or off, stored as "on"/"off" unless other words are given (the lock settings use "1"/"0"). */
export const persistedFlag = (key: string, fallback: boolean, words: [on: string, off: string] = ["on", "off"]) =>
  persisted<boolean>(key, fallback, (r) => (r === words[0] ? true : r === words[1] ? false : undefined), (v) => (v ? words[0] : words[1]));

/** A number from a fixed list. */
export const persistedNumber = (key: string, choices: readonly number[], fallback: number) =>
  persisted<number>(key, fallback, (r) => choices.find((c) => c === Number(r)), String);

/** Any JSON value; `merge` lays saved object fields over the defaults so new fields still get a default. */
export const persistedJSON = <T extends object>(key: string, fallback: T, merge = true) =>
  persisted<T>(key, fallback, (r) => { try { const v = JSON.parse(r); return merge && !Array.isArray(v) ? { ...fallback, ...v } : v; } catch { return undefined; } }, JSON.stringify);

/** A set of words, saved as a JSON list. */
export const persistedSet = (key: string, fallback: string[] = []) =>
  persisted<Set<string>>(key, new Set(fallback), (r) => { try { return new Set<string>(JSON.parse(r)); } catch { return undefined; } }, (s) => JSON.stringify([...s]));
