import { createSignal } from "solid-js";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { openVaultSafely } from "./Welcome";
import { bump, config, fail, setConfig, setThemePref, setVault, themePref, toast, vault } from "../lib/store";

export default function Settings() {
  const [name, setName] = createSignal<string>(config().name ?? "");
  const [tmdb, setTmdb] = createSignal<string>(config().tmdbKey ?? "");
  const [busy, setBusy] = createSignal(false);

  const saveName = async () => {
    try {
      setConfig(await api.setConfig({ name: name().trim() }));
      toast("Saved");
    } catch (e) { fail(e); }
  };
  const rebuild = async () => {
    setBusy(true);
    try {
      const s = await api.rebuildIndex();
      toast(`Rebuilt the index from ${s.files} files`);
      bump();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const switchVault = async () => {
    const dir = await open({ directory: true, title: "Open a vault folder" });
    if (typeof dir !== "string") return;
    try {
      const v = await openVaultSafely(dir, false);
      if (v) { setVault(v); bump(); }
    } catch (e) { fail(e); }
  };

  return (
    <section class="view settings">
      <div class="top"><div><h1>Settings</h1><div class="sub">Preferences for this Mac and this vault.</div></div></div>

      <div class="card">
        <h3>Appearance</h3>
        <p>Auto follows your Mac's light or dark mode.</p>
        <div class="seg">
          <button class={themePref() === "light" ? "on" : ""} onClick={() => setThemePref("light")}>☀ Light</button>
          <button class={themePref() === "system" ? "on" : ""} onClick={() => setThemePref("system")}>◐ Auto</button>
          <button class={themePref() === "dark" ? "on" : ""} onClick={() => setThemePref("dark")}>☾ Dark</button>
        </div>
      </div>

      <div class="card">
        <h3>Your name</h3>
        <p>Used in the greeting on Home.</p>
        <div class="row">
          <input class="input" style={{ width: "260px" }} value={name()} placeholder="e.g. Sam" onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && saveName()} />
          <button class="btn" onClick={saveName}>Save</button>
        </div>
      </div>

      <div class="card">
        <h3>Movie posters (optional)</h3>
        <p>Book, anime and TV show lookups work without setup. For movie posters, paste a free API key from TMDB (themoviedb.org → Settings → API). Without it, movie lookups use Wikipedia and have no posters. The key is stored on this Mac only, not in your vault.</p>
        <div class="row">
          <input class="input" style={{ width: "340px" }} type="password" placeholder="TMDB API key (v3)" value={tmdb()} onInput={(e) => setTmdb(e.currentTarget.value)} />
          <button class="btn" onClick={async () => { try { setConfig(await api.setConfig({ tmdbKey: tmdb().trim() })); toast(tmdb().trim() ? "Saved. Movie lookups now use TMDB." : "Removed"); } catch (e) { fail(e); } }}>Save</button>
        </div>
      </div>

      <div class="card">
        <h3>Vault</h3>
        <p>All your data lives in this folder as Markdown and CSV files. The <code>.ltms</code> folder inside holds the search index, layouts and caches; the index is rebuilt from your files whenever needed.</p>
        <div class="path">{vault()?.path}</div>
        <div class="row" style={{ "margin-top": "12px", "flex-wrap": "wrap" }}>
          <button class="btn" onClick={() => api.reveal(vault()!.path)}>Show in Finder</button>
          <button class="btn" onClick={() => api.reveal(vault()!.path + "/Templates")}>Open Templates folder</button>
          <button class="btn" disabled={busy()} onClick={rebuild}>{busy() ? "Rebuilding…" : "↻ Rebuild index"}</button>
          <button class="btn" onClick={switchVault}>Open another vault…</button>
        </div>
      </div>

      <div class="card">
        <h3>Shortcuts</h3>
        <p style={{ "margin-bottom": 0, "line-height": 2 }}>
          <kbd>⌘K</kbd> command palette and search · <kbd>⌘J</kbd> today's journal · <kbd>⌘N</kbd> new note · <kbd>⇧⌘N</kbd> quick capture · <kbd>⌘1</kbd> Home · <kbd>⌘2</kbd> Journal · <kbd>⌘3</kbd> Notes · <kbd>⌘4</kbd> Habits · <kbd>⌘,</kbd> Settings<br />
          In the journal: type <kbd>[[</kbd> to link a note, day or habit (a link to a page that doesn't exist yet creates a note), <kbd>⌘</kbd>-click a link to open it, <kbd>⌘[</kbd>/<kbd>⌘]</kbd> previous/next day, <kbd>⌘S</kbd> save now (it also saves as you type).
        </p>
      </div>
    </section>
  );
}
