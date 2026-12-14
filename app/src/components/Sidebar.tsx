import { createResource, For, Show } from "solid-js";
import { api } from "../lib/api";
import { today } from "../lib/dates";
import { dataVersion, go, openJournal, route, setCaptureOpen, setPaletteOpen, setThemePref, themePref, vault, type View } from "../lib/store";

const soon: [string, string, string][] = [
  ["▦", "Calendar", "later"],
  ["📚", "Books", "later"],
  ["🎬", "Movies", "later"],
  ["🌸", "Anime", "later"],
  ["◆", "Projects", "later"],
];

export default function Sidebar() {
  const [counts] = createResource(dataVersion, async () => {
    const [j, h, n] = await Promise.all([api.journalStats(today()), api.habitSummary(today()), api.noteCounts()]);
    return { entries: j.entries, habits: `${h.todayDone}/${h.todayDue}`, notes: n.total, inbox: n.byKind.fleeting ?? 0 };
  });
  const item = (view: View, icon: string, label: string, count?: () => string | number | undefined) => (
    <a class={route().view === view ? "on" : ""} onClick={() => (view === "journal" ? openJournal() : go(view))}>
      <span class="ic">{icon}</span>{label}
      <Show when={count?.() !== undefined}><span class="cnt">{count!()}</span></Show>
    </a>
  );
  return (
    <aside class="side">
      <div class="vault-badge" title={vault()?.path}>
        <b>{(vault()?.name ?? "L")[0].toUpperCase()}</b>
        <div><div class="nm">{vault()?.name}</div><small>Local vault</small></div>
      </div>
      <button class="search-btn" onClick={() => setPaletteOpen(true)}>⌕ <span>Search or run…</span><kbd>⌘K</kbd></button>
      <nav class="nav">
        {item("home", "⌂", "Home")}
        {item("journal", "✎", "Journal", () => counts()?.entries)}
        {item("notes", "◇", "Notes", () => counts()?.notes)}
        <Show when={counts()?.inbox}>
          <a class={route().view === "notes" && route().filter === "inbox" ? "on" : ""} style={{ "padding-left": "34px", "font-size": "12.5px" }} onClick={() => go("notes", { filter: "inbox" })}>
            📥 Inbox<span class="cnt">{counts()?.inbox}</span>
          </a>
        </Show>
        {item("habits", "◉", "Habits", () => counts()?.habits)}
        <div class="nav-h">Coming up</div>
        <For each={soon}>
          {([ic, label, when]) => (
            <a class="off" title={when === "next" ? "Next build" : "A later phase"}>
              <span class="ic">{ic}</span>{label}<span class="soon">{when}</span>
            </a>
          )}
        </For>
      </nav>
      <div class="grow" />
      <button class="capture-btn" onClick={() => setCaptureOpen(true)}>✦ Quick capture <kbd>⇧⌘N</kbd></button>
      <div class="seg theme-seg">
        <button class={themePref() === "light" ? "on" : ""} onClick={() => setThemePref("light")}>☀ Light</button>
        <button class={themePref() === "system" ? "on" : ""} onClick={() => setThemePref("system")}>◐ Auto</button>
        <button class={themePref() === "dark" ? "on" : ""} onClick={() => setThemePref("dark")}>☾ Dark</button>
      </div>
      <nav class="nav">{item("settings", "⚙", "Settings")}</nav>
    </aside>
  );
}
