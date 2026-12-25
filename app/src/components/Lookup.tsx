// "Look up" a book, anime, movie or show in a public catalogue and fill the
// record's fields from it. The cover is downloaded into the vault.
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { api, type Field, type LookupItem, type LookupProvider, type Module, type RecordData } from "../lib/api";
import { fieldOf, isChoice } from "../lib/collections";
import { bump, fail, toast } from "../lib/store";
import { Modal } from "./ui";

/** A record's fields as they are on disk now ("only empty fields" must not be judged from an old copy). */
const valuesNow = async (r: RecordData) =>
  (await api.records(r.module)).find((x) => x.path === r.path)?.values ?? r.values;

export const PROVIDERS: { id: LookupProvider; label: string; short: string; source: string; fields: string[] }[] = [
  { id: "books", label: "Books", short: "Open Library", source: "Open Library", fields: ["cover", "author", "pages", "year", "genres", "link"] },
  { id: "anime", label: "Anime", short: "AniList", source: "AniList", fields: ["cover", "episodes", "studio", "season", "year", "genres", "link", "summary"] },
  { id: "movies", label: "Movies & shows", short: "TMDB or Wikipedia", source: "TMDB with a key, otherwise Wikipedia (no posters)", fields: ["cover", "kind", "year", "director", "summary", "link"] },
  { id: "shows", label: "TV shows", short: "TVmaze", source: "TVmaze", fields: ["cover", "kind", "year", "genres", "summary", "link"] },
  { id: "manga", label: "Manga", short: "AniList", source: "AniList", fields: ["cover", "author", "kind", "chapters", "volumes", "year", "genres", "link", "summary"] },
  { id: "games", label: "Games", short: "Wikidata", source: "Wikidata (no covers)", fields: ["author", "kind", "year", "genres", "summary", "link"] },
  { id: "music", label: "Music", short: "MusicBrainz", source: "MusicBrainz and the Cover Art Archive", fields: ["cover", "author", "kind", "year", "genres", "link"] },
];
export const providerName = (id?: string) => PROVIDERS.find((p) => p.id === id);

/** Guess which field each lookup value should go into, from field names and types. */
export function autoMap(m: Module, provider: LookupProvider): Record<string, string> {
  const out: Record<string, string> = {};
  const find = (pred: (f: Field) => boolean) => m.fields.find((f) => pred(f) && !Object.values(out).includes(f.key))?.key;
  const name = (f: Field, ...words: string[]) => words.some((w) => f.name.toLowerCase().includes(w));
  for (const pf of providerName(provider)?.fields ?? []) {
    const key =
      pf === "cover" ? find((f) => f.type === "url" && name(f, "cover", "poster", "image", "art")) :
      pf === "link" ? find((f) => f.type === "url" && name(f, "link", "url", "anilist", "page", "site")) :
      pf === "genres" ? find((f) => isChoice(f) && name(f, "genre", "tag", "categor")) :
      pf === "kind" ? find((f) => isChoice(f) && name(f, "type", "kind", "format")) :
      pf === "pages" || pf === "episodes" || pf === "year" || pf === "chapters" || pf === "volumes" ?
        find((f) => f.type === "number" && name(f, pf === "pages" ? "page" : pf === "year" ? "year" : pf === "volumes" ? "volume" : "total")) :
      pf === "author" ? find((f) => f.type === "text" && name(f, "author", "artist", "developer", "creator", "by")) :
      find((f) => (f.type === "text" || f.type === "select") && name(f, pf));
    if (key) out[pf] = key;
  }
  return out;
}

/** Turn a lookup result into field values, matching choices to existing options. */
export async function valuesFrom(m: Module, item: LookupItem, current: Record<string, any> = {}, onlyEmpty = false, map = m.lookup?.map ?? {}) {
  const vals: Record<string, any> = {};
  const isEmpty = (v: any) => v == null || v === "" || (Array.isArray(v) && !v.length);
  for (const [pf, key] of Object.entries(map)) {
    const f = fieldOf(m, key);
    if (!f || (onlyEmpty && !isEmpty(current[key]))) continue;
    if (pf === "cover") {
      if (!item.cover) continue;
      try { vals[key] = await api.coverDownload(item.cover, item.title); } catch { vals[key] = item.cover; }
      continue;
    }
    const raw = item.fields[pf];
    if (raw == null || raw === "" || (Array.isArray(raw) && !raw.length)) continue;
    const opts = f.options ?? [];
    const match = (x: any) => opts.find((o) => o.value.toLowerCase() === String(x).toLowerCase() || String(x).toLowerCase().includes(o.value.toLowerCase()))?.value;
    if (f.type === "multi_select") {
      const picked = [...new Set((Array.isArray(raw) ? raw : [raw]).map(match).filter(Boolean))];
      if (picked.length) vals[key] = picked;
    } else if (f.type === "select" || f.type === "status") {
      const one = (Array.isArray(raw) ? raw : [raw]).map(match).find(Boolean);
      if (one) vals[key] = one;
    } else if (f.type === "number" || f.type === "rating") {
      if (!Number.isNaN(Number(raw))) vals[key] = Number(raw);
    } else {
      vals[key] = Array.isArray(raw) ? raw.join(", ") : String(raw);
    }
  }
  return vals;
}

export default function LookupDialog(p: { module: Module; record?: RecordData; onClose: () => void; onDone: (path: string) => void }) {
  const provider = () => p.module.lookup!.provider;
  const [q, setQ] = createSignal(p.record?.title ?? "");
  const [results, setResults] = createSignal<LookupItem[] | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [busy, setBusy] = createSignal<number | null>(null);
  const [onlyEmpty, setOnlyEmpty] = createSignal(true);
  let timer: number | undefined;
  let seq = 0;
  const run = async (query: string) => {
    const my = ++seq;
    if (query.trim().length < 2) { setResults(null); return; }
    setLoading(true);
    try {
      const r = await api.lookupSearch(provider(), query);
      if (my === seq) setResults(r);
    } catch (e) { if (my === seq) { setResults([]); fail(e); } } finally { if (my === seq) setLoading(false); }
  };
  createEffect(on(q, (query) => { clearTimeout(timer); timer = window.setTimeout(() => run(query), 450); }));
  onCleanup(() => clearTimeout(timer));

  const pick = async (item: LookupItem, i: number) => {
    setBusy(i);
    try {
      if (p.record) {
        const vals = await valuesFrom(p.module, item, await valuesNow(p.record), onlyEmpty());
        // only what was filled: the rest (the title too) may have changed since this record was read
        await api.recordSave({ ...p.record, title: "", values: vals, body: null });
        toast(Object.keys(vals).length === 0 ? "Nothing to fill: those fields already have values (untick “Only fill empty fields” to replace them)" : `Filled ${Object.keys(vals).length} field${Object.keys(vals).length === 1 ? "" : "s"} from ${providerName(provider())?.short}`);
        bump();
        p.onDone(p.record.path);
      } else {
        const vals = await valuesFrom(p.module, item);
        // new records start in the first status (e.g. "Want to read") so they show on the board
        const status = p.module.fields.find((f) => f.type === "status" && f.options?.length);
        if (status && vals[status.key] == null) vals[status.key] = status.options![0].value;
        const r = await api.recordCreate(p.module.id, item.title, vals);
        bump();
        p.onDone(r.path);
      }
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const blank = async () => {
    try { const r = await api.recordCreate(p.module.id, q().trim()); bump(); p.onDone(r.path); } catch (e) { fail(e); }
  };

  return (
    <Modal search title={p.record ? `Look up “${p.record.title}”` : `Add to ${p.module.name}`} onClose={p.onClose} width={560}>
      <input class="input" style={{ "font-size": "15px", padding: "10px 12px" }} placeholder={`Search ${providerName(provider())?.label.toLowerCase()} by title…`}
        value={q()} onInput={(e) => setQ(e.currentTarget.value)} ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })}
        onKeyDown={(e) => { if (e.key === "Enter" && results()?.[0]) pick(results()![0], 0); }} />
      <div class="lk-meta">
        <span class="faint">From {providerName(provider())?.source}. Only your search text is sent.</span>
        <Show when={p.record}><label class="check" style={{ margin: 0 }}><input type="checkbox" checked={onlyEmpty()} onChange={(e) => setOnlyEmpty(e.currentTarget.checked)} /> Only fill empty fields</label></Show>
      </div>
      <div class="lk-results">
        <Show when={loading()}><div class="empty">Searching…</div></Show>
        <Show when={!loading() && results() && !results()!.length}><div class="empty">Nothing found. Try another spelling, or add it without a lookup.</div></Show>
        <For each={results() ?? []}>
          {(it, i) => (
            <button class="lk-item" disabled={busy() != null} onClick={() => pick(it, i())}>
              <Show when={it.cover} fallback={<span class="lk-cover none">{it.title.slice(0, 1)}</span>}><img class="lk-cover" src={it.cover} alt="" loading="lazy" /></Show>
              <span class="lk-text">
                <b>{it.title}{it.year ? <span class="faint"> ({it.year})</span> : ""}</b>
                <small>{it.subtitle}</small>
              </span>
              <span class="lk-go">{busy() === i() ? "Saving…" : p.record ? "Use" : "Add"}</span>
            </button>
          )}
        </For>
      </div>
      <div class="foot">
        <Show when={!p.record}><button class="btn" onClick={blank}>Add “{q().trim() || "untitled"}” without lookup</button></Show>
        <button class="btn spacer" onClick={p.onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

/** "Fill missing details": look up every record by its title and fill only the empty mapped
 *  fields (synopsis, cover, episodes…). Existing values are never replaced. */
export function BulkFillDialog(p: { module: Module; onClose: () => void }) {
  const provider = () => p.module.lookup!.provider;
  const map = () => p.module.lookup!.map;
  const [todo, setTodo] = createSignal<RecordData[] | null>(null);
  const [state, setState] = createSignal<"ready" | "running" | "done">("ready");
  const [at, setAt] = createSignal(0);
  const [filled, setFilled] = createSignal(0);
  const [missed, setMissed] = createSignal<string[]>([]);
  let stop = false;
  const isEmpty = (v: any) => v == null || v === "" || (Array.isArray(v) && !v.length);
  const names = () => Object.values(map()).map((k) => fieldOf(p.module, k)?.name).filter(Boolean) as string[];
  api.records(p.module.id).then((rs) => setTodo(rs.filter((r) => Object.values(map()).some((k) => fieldOf(p.module, k) && isEmpty(r.values[k]))))).catch((e) => { fail(e); setTodo([]); });
  onCleanup(() => { stop = true; });

  const start = async () => {
    const list = todo() ?? [];
    setState("running");
    for (let i = 0; i < list.length && !stop; i++) {
      setAt(i);
      const r = list[i];
      try {
        const found = await api.lookupSearch(provider(), r.title);
        if (!found.length) { setMissed((m) => [...m, r.title]); }
        else {
          const vals = await valuesFrom(p.module, found[0], await valuesNow(r), true);
          if (Object.keys(vals).length) {
            await api.recordSave({ ...r, title: "", values: vals, body: null });
            setFilled((n) => n + 1);
          }
        }
      } catch { setMissed((m) => [...m, r.title]); }
      await new Promise((ok) => setTimeout(ok, 800)); // stay well under the catalogue's rate limit
    }
    setAt(list.length);
    setState("done");
    bump();
  };

  return (
    <Modal title="Fill missing details" onClose={() => { if (state() === "running") stop = true; bump(); p.onClose(); }} width={460}>
      <Show when={todo()} fallback={<div class="empty">Checking records…</div>}>
        {(list) => (
          <>
            <Show when={state() === "ready"}>
              <p style={{ "margin-top": 0 }}>
                {list().length === 0 ? "Every record already has these details." : `${list().length} ${list().length === 1 ? "record is" : "records are"} missing details.`}
              </p>
              <p class="faint" style={{ "font-size": "12.5px" }}>
                Looks each one up by its title on {providerName(provider())?.source} and fills only empty fields ({names().join(", ")}). Existing values are never replaced. Only the titles are sent. About {Math.max(1, Math.ceil(list().length * 1.3 / 60))} min.
              </p>
              <div class="acts" style={{ "justify-content": "flex-end", "margin-top": "12px" }}>
                <button class="btn" onClick={p.onClose}>Cancel</button>
                <button class="btn pri" disabled={!list().length} onClick={start}>Fill {list().length} {list().length === 1 ? "record" : "records"}</button>
              </div>
            </Show>
            <Show when={state() !== "ready"}>
              <div class="bf-bar"><div style={{ width: `${(at() / Math.max(1, list().length)) * 100}%` }} /></div>
              <p style={{ margin: "8px 0 0" }}>
                {state() === "running" ? `Looking up ${at() + 1} of ${list().length}: ${list()[at()]?.title ?? ""}` : `Done. Filled ${filled()} of ${list().length}.`}
              </p>
              <Show when={missed().length}>
                <p class="faint" style={{ "font-size": "12.5px" }}>No match for: {missed().join(", ")}. Use Look up on those to pick the right title.</p>
              </Show>
              <div class="acts" style={{ "justify-content": "flex-end", "margin-top": "12px" }}>
                <button class="btn" onClick={() => { stop = true; bump(); p.onClose(); }}>{state() === "running" ? "Stop" : "Close"}</button>
              </div>
            </Show>
          </>
        )}
      </Show>
    </Modal>
  );
}
