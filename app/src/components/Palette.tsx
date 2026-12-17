import { createEffect, createMemo, createResource, createSignal, For, on, onMount, Show } from "solid-js";
import { Ico } from "./Icon";
import { Portal } from "solid-js/web";
import { api, type Habit } from "../lib/api";
import { addDays, shortDate, today } from "../lib/dates";
import { bump, fail, followLink, go, openCollection, openHabit, openJournal, openNote, setBuilderFor, setCaptureOpen, setLogMediaOpen, setPaletteOpen, setThemePref, themePref, toast } from "../lib/store";

interface Item { group: string; icon: string; label: string; detail?: string; hint?: string; run: () => void }

export default function Palette() {
  const [q, setQ] = createSignal("");
  const [sel, setSel] = createSignal(0);
  const [habits] = createResource(() => api.habits());
  const [hits] = createResource(
    () => (q().trim().length >= 2 ? q().trim() : null),
    (query) => api.search(query, undefined, 12),
  );
  let input!: HTMLInputElement;
  onMount(() => input.focus());
  const close = () => setPaletteOpen(false);

  const commands = (): Item[] => [
    { group: "Go to", icon: "⌂", label: "Home", run: () => go("home") },
    { group: "Go to", icon: "✎", label: "Today's journal", hint: "⌘J", run: () => openJournal() },
    { group: "Go to", icon: "✎", label: "Yesterday's journal", run: () => openJournal(addDays(today(), -1)) },
    { group: "Go to", icon: "◇", label: "Notes", run: () => go("notes") },
    { group: "Go to", icon: "📥", label: "Notes inbox", run: () => go("notes", { filter: "inbox" }) },
    { group: "Go to", icon: "◉", label: "Habits", run: () => go("habits") },
    { group: "Go to", icon: "▦", label: "Calendar", hint: "⌘5", run: () => go("calendar") },
    { group: "Go to", icon: "⚙", label: "Settings", hint: "⌘,", run: () => go("settings") },
    { group: "Actions", icon: "＋", label: "New note", hint: "⌘N", run: () => import("../views/Notes").then((m) => m.newNote()) },
    { group: "Actions", icon: "✦", label: "Quick capture to inbox", hint: "⇧⌘N", run: () => setCaptureOpen(true) },
    { group: "Actions", icon: "🎬", label: "Log media (book, film, show, anime, manga, game, album)", hint: "⌘L", run: () => setLogMediaOpen(true) },
    { group: "Actions", icon: "＋", label: "New map of content", run: () => import("../views/Notes").then((m) => m.newNote("moc")) },
    { group: "Actions", icon: "＋", label: "New habit", run: () => go("habits", { habit: "__new" }) },
    { group: "Actions", icon: "▤", label: "New collection (Books, Projects, your own…)", run: () => setBuilderFor("__new") },
    {
      group: "Actions", icon: "◐", label: `Switch to ${themePref() === "dark" ? "light" : "dark"} theme`,
      run: () => setThemePref(document.documentElement.dataset.theme === "dark" ? "light" : "dark"),
    },
    {
      group: "Actions", icon: "↻", label: "Rebuild index from files",
      run: async () => {
        try {
          const s = await api.rebuildIndex();
          toast(`Indexed ${s.files} files`);
          bump();
        } catch (e) { fail(e); }
      },
    },
  ];

  const [mods] = createResource(() => api.modules());
  const moduleItems = (): Item[] =>
    (mods() ?? []).flatMap((m) => [
      { group: "Collections", icon: m.icon, label: m.name, detail: `${m.count ?? 0} records`, run: () => openCollection(m.id) },
      { group: "Actions", icon: "＋", label: `New ${m.name.replace(/s$/, "").toLowerCase()} in ${m.name}`, run: async () => {
        try { const r = await api.recordCreate(m.id, ""); bump(); openCollection(m.id, r.path); } catch (e) { fail(e); }
      } },
    ]);
  const habitItems = (): Item[] =>
    (habits() ?? []).filter((h: Habit) => !h.archived).map((h) => ({
      group: "Habits", icon: h.icon, label: h.name, detail: "Open habit", run: () => openHabit(h.id),
    }));

  const items = createMemo<Item[]>(() => {
    const term = q().trim().toLowerCase();
    const base = [...commands(), ...moduleItems(), ...habitItems()].filter((i) => !term || i.label.toLowerCase().includes(term));
    // a typed date jumps straight to that day
    const dateItem: Item[] = /^\d{4}-\d{2}-\d{2}$/.test(term)
      ? [{ group: "Go to", icon: "✎", label: `Journal for ${shortDate(term)}`, run: () => openJournal(term) }]
      : [];
    const found = (hits() ?? []).map<Item>((h) => ({
      group: "Search results",
      icon: h.module === "journal" ? "✎" : h.module === "habit" ? "◉" : h.module.startsWith("record:") ? (mods()?.find((m) => `record:${m.id}` === h.module)?.icon ?? "▤") : "◇",
      label: h.module === "journal" ? `${shortDate(h.date!)}${h.title ? " · " + h.title : ""}` : h.title,
      detail: h.snippet,
      run: () => (h.module === "journal" ? openJournal(h.date!) : h.module === "habit" ? followLink(h.title) : h.module === "note" ? openNote(h.path) : h.module.startsWith("record:") ? openCollection(h.module.slice(7), h.path) : api.reveal(h.path)),
    }));
    return [...dateItem, ...(term ? base.slice(0, 8) : base), ...found];
  });
  createEffect(on(items, () => setSel(0)));

  const run = (i: Item | undefined) => {
    if (!i) return;
    close();
    i.run();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, items().length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
    else if (e.key === "Enter") run(items()[sel()]);
  };
  createEffect(() => document.querySelector(".palette .it.sel")?.scrollIntoView({ block: "nearest" }), sel());

  // «term» markers from SQLite snippets → highlighted spans
  const snippet = (s: string) =>
    s.split(/(«[^»]*»)/).map((part) => (part.startsWith("«") ? <mark>{part.slice(1, -1)}</mark> : part));

  return (
    <Portal>
      <div class="overlay" style={{ "place-items": "start center" }} onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div class="palette">
          <input ref={input} placeholder="Search notes, journal and habits, or type a command…" value={q()} onInput={(e) => setQ(e.currentTarget.value)} onKeyDown={onKey} />
          <div class="list">
            <For each={items()}>
              {(it, i) => (
                <>
                  <Show when={i() === 0 || items()[i() - 1].group !== it.group}><div class="grp">{it.group}</div></Show>
                  <div class={`it ${sel() === i() ? "sel" : ""}`} onMouseEnter={() => setSel(i())} onClick={() => run(it)}>
                    <span class="ic"><Ico v={it.icon} /></span>
                    <div style={{ "min-width": 0 }}>
                      {it.label}
                      <Show when={it.detail}><small>{it.group === "Search results" ? snippet(it.detail!) : it.detail}</small></Show>
                    </div>
                    <Show when={it.hint}><span class="hint">{it.hint}</span></Show>
                  </div>
                </>
              )}
            </For>
            <Show when={!items().length}><div class="empty">Nothing found</div></Show>
          </div>
        </div>
      </div>
    </Portal>
  );
}
