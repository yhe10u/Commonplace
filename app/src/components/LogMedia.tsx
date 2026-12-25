// "Log media": one search across every catalogue (books, films, shows, anime,
// manga, games, music). Pick a result, pick the tracker and status, and it's
// logged with its details and cover. Opened with ⌘L or from the command palette.
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show } from "solid-js";
import { Ico } from "./Icon";
import { api, type LookupItem, type LookupProvider, type Module } from "../lib/api";
import { bump, fail, openCollection, toast } from "../lib/store";
import { autoMap, providerName, valuesFrom } from "./Lookup";
import { Modal } from "./ui";

const KINDS: { medium: string; label: string; provider: LookupProvider }[] = [
  { medium: "book", label: "Books", provider: "books" },
  { medium: "movie", label: "Movies", provider: "movies" },
  { medium: "show", label: "Shows", provider: "shows" },
  { medium: "anime", label: "Anime", provider: "anime" },
  { medium: "manga", label: "Manga", provider: "manga" },
  { medium: "game", label: "Games", provider: "games" },
  { medium: "album", label: "Music", provider: "music" },
];
const kindOf = (medium: string) => KINDS.find((k) => k.medium === medium) ?? KINDS[0];
const LABEL: Record<string, string> = { book: "Book", movie: "Movie", show: "Show", anime: "Anime", manga: "Manga", game: "Game", album: "Album" };

/** Trackers that suit this kind of media, best first: one made for it, then
 *  one for a close kind (a show can go in "Movies & Shows"). */
const suits = (m: Module, provider: LookupProvider) => {
  const p = m.lookup?.provider;
  if (p === provider) return 2;
  if ((provider === "shows" && p === "movies") || (provider === "movies" && p === "shows")) return 1;
  return 0;
};

export default function LogMedia(p: { onClose: () => void }) {
  const [q, setQ] = createSignal("");
  const [only, setOnly] = createSignal<string>("all");
  const [results, setResults] = createSignal<LookupItem[] | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [picked, setPicked] = createSignal<LookupItem | null>(null);
  const [trackerId, setTrackerId] = createSignal<string | null>(null);
  const [status, setStatus] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [modules, { refetch }] = createResource(() => api.modules());
  const [templates] = createResource(() => api.moduleTemplates());

  // ---------- search ----------
  let timer: number | undefined;
  let seq = 0;
  const run = async (query: string, kind: string) => {
    const my = ++seq;
    if (query.trim().length < 2) { setResults(null); return; }
    setLoading(true);
    try {
      // "All" asks every catalogue for a few; one kind asks its catalogue for more
      const r = kind === "all" ? await api.lookupSearchAll(query) : await api.lookupSearch(kindOf(kind).provider, query);
      if (my === seq) setResults(r);
    } catch (e) { if (my === seq) { setResults([]); fail(e); } } finally { if (my === seq) setLoading(false); }
  };
  createEffect(on([q, only], ([query, kind]) => { clearTimeout(timer); timer = window.setTimeout(() => run(query, kind), 450); }));
  onCleanup(() => clearTimeout(timer));
  const shown = () => (results() ?? []).filter((r) => only() === "all" || r.medium === only());

  // ---------- choosing where it goes ----------
  const provider = () => kindOf(picked()?.medium ?? "book").provider;
  const trackers = createMemo(() =>
    [...(modules() ?? [])].filter((m) => (m.kind ?? "collection") === "collection").sort((a, b) => suits(b, provider()) - suits(a, provider())),
  );
  const tracker = () => trackers().find((m) => m.id === trackerId()) ?? null;
  const statusField = () => tracker()?.fields.find((f) => f.type === "status" && f.options?.length);
  // a ready-made tracker for this kind, when you don't have one yet
  const starter = () => (trackers().some((m) => suits(m, provider()) > 0) ? null : templates()?.find((t) => t.lookup?.provider === provider()));
  const choose = (item: LookupItem) => {
    setPicked(item);
    const best = [...(modules() ?? [])].filter((m) => (m.kind ?? "collection") === "collection")
      .sort((a, b) => suits(b, kindOf(item.medium).provider) - suits(a, kindOf(item.medium).provider))[0];
    setTrackerId(best && suits(best, kindOf(item.medium).provider) > 0 ? best.id : null);
  };
  createEffect(on(trackerId, () => setStatus(statusField()?.options?.[0]?.value ?? null)));
  const createStarter = async () => {
    const t = starter();
    if (!t) return;
    try {
      const m = await api.moduleSave({ ...t, id: "" });
      await refetch();
      bump();
      setTrackerId(m.id);
    } catch (e) { fail(e); }
  };

  const log = async () => {
    const item = picked();
    const m = tracker();
    if (!item || !m) return;
    setBusy(true);
    try {
      // the tracker's own lookup settings if it was made for this kind, else a best guess from its field names
      const map = m.lookup?.provider === provider() ? m.lookup.map : autoMap(m, provider());
      const vals = await valuesFrom(m, item, {}, false, map);
      const sf = statusField();
      if (sf && status()) vals[sf.key] = status();
      const r = await api.recordCreate(m.id, item.title, vals);
      bump();
      toast(`Logged “${item.title}” in ${m.name}`);
      p.onClose();
      openCollection(m.id, r.path);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <Modal search title="Log media" onClose={p.onClose} width={620}>
      <Show when={picked()} fallback={
        <>
          <input class="input" style={{ "font-size": "15px", padding: "10px 12px" }} placeholder="Search any book, film, show, anime, manga, game or album…"
            value={q()} onInput={(e) => setQ(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())}
            onKeyDown={(e) => { if (e.key === "Enter" && shown()[0]) choose(shown()[0]); }} />
          <div class="seg sm lm-kinds">
            <button class={only() === "all" ? "on" : ""} onClick={() => setOnly("all")}>All</button>
            <For each={KINDS}>{(k) => <button class={only() === k.medium ? "on" : ""} onClick={() => setOnly(k.medium)}>{k.label}</button>}</For>
          </div>
          <div class="lk-meta"><span class="faint">
            {only() === "all" ? "Open Library, TMDB or Wikipedia, TVmaze, AniList, Wikidata and MusicBrainz" : `From ${providerName(kindOf(only()).provider)?.source}`}. Only your search text is sent.
          </span></div>
          <div class="lk-results">
            <Show when={loading()}><div class="empty">Searching…</div></Show>
            <Show when={!loading() && results() && !shown().length}><div class="empty">Nothing found. Try another spelling or another kind.</div></Show>
            <Show when={!results() && !loading()}><div class="empty">Type a title to search.</div></Show>
            <For each={loading() ? [] : shown()}>
              {(it) => (
                <button class="lk-item" onClick={() => choose(it)}>
                  <Show when={it.cover} fallback={<span class="lk-cover none">{it.title.slice(0, 1)}</span>}>
                    <img class="lk-cover" src={it.cover} alt="" loading="lazy" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
                  </Show>
                  <span class="lk-text">
                    <b>{it.title}{it.year ? <span class="faint"> ({it.year})</span> : ""}</b>
                    <small>{it.subtitle}</small>
                  </span>
                  <span class="lm-kind">{LABEL[it.medium] ?? it.medium}</span>
                </button>
              )}
            </For>
          </div>
          <div class="foot"><button class="btn spacer" onClick={p.onClose}>Cancel</button></div>
        </>
      }>
        {(it) => (
          <>
            <div class="lm-picked">
              <Show when={it().cover} fallback={<span class="lk-cover none">{it().title.slice(0, 1)}</span>}>
                <img class="lk-cover" src={it().cover} alt="" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
              </Show>
              <span class="lk-text">
                <b>{it().title}{it().year ? <span class="faint"> ({it().year})</span> : ""}</b>
                <small>{LABEL[it().medium]} — {it().subtitle}</small>
              </span>
            </div>
            <div class="lm-row">
              <span class="lm-k">Add to</span>
              <div class="seg sm">
                <For each={trackers()}>
                  {(m) => <button class={trackerId() === m.id ? "on" : ""} onClick={() => setTrackerId(m.id)}><Ico v={m.icon} /> {m.name}</button>}
                </For>
                <Show when={starter()}>{(t) => <button onClick={createStarter} title={t().description}>＋ <Ico v={t().icon} /> New {t().name} tracker</button>}</Show>
              </div>
            </div>
            <Show when={statusField()}>
              {(sf) => (
                <div class="lm-row">
                  <span class="lm-k">{sf().name}</span>
                  <div class="seg sm">
                    <For each={sf().options}>{(o) => <button class={status() === o.value ? "on" : ""} onClick={() => setStatus(o.value)}>{o.value}</button>}</For>
                  </div>
                </div>
              )}
            </Show>
            <Show when={tracker() && suits(tracker()!, provider()) === 0}>
              <div class="faint lm-note">This tracker isn't made for {LABEL[it().medium]?.toLowerCase()}s; the details go into fields with matching names.</div>
            </Show>
            <div class="foot">
              <button class="btn" onClick={() => setPicked(null)}>‹ Back</button>
              <button class="btn spacer" onClick={p.onClose}>Cancel</button>
              <button class="btn pri" disabled={!tracker() || busy()} onClick={log}>{busy() ? "Saving…" : "Log it"}</button>
            </div>
          </>
        )}
      </Show>
    </Modal>
  );
}
