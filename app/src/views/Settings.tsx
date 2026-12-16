import { createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { openVaultSafely } from "./Welcome";
import { bump, config, fail, FONTS, font, setConfig, setFont, setSideMode, setSkin, setThemePref, setVault, SIDE_MODES, sideMode, skin, skinScheme, SKINS, themePref, toast, vault, type Skin } from "../lib/store";
import { G } from "../components/Icon";
import { ChevronDown } from "lucide-solid";
import { setSoundOn, soundOn } from "../lib/sound";

const SWATCH: Record<Skin, string[]> = {
  default: ["#0e1b1b", "#152a2a", "#e8f3f2", "#32c9ca"],
  minimal: ["#fbfbf9", "#fbfbf9", "#1d1d1b", "#e6e6e1"],
  paper: ["#e9dec4", "#f3ead7", "#9a5b2a", "#f8f1e1"],
  xp: ["#6c8fd8", "#0a46b6", "#3c9e3c", "#ece9d8"],
  aqua: ["#dde4ec", "#ececec", "#3d8bf0", "#ffffff"],
  tile: ["#1d5fa8", "#1f6b2c", "#9b1b3d", "#4f2f9a"],
  terminal: ["#0b0f0c", "#0e1410", "#7ce38b", "#1f3324"],
};

export default function Settings() {
  const [name, setName] = createSignal<string>(config().name ?? "");
  const [tmdb, setTmdb] = createSignal<string>(config().tmdbKey ?? "");
  const [claude, { refetch: refetchClaude }] = createResource(() => api.claudeStatus());
  const claudeCodeCmd = () => `claude mcp add ltms --scope user -- "${claude()?.exe ?? "/Applications/LTMS.app/Contents/MacOS/ltms"}" mcp --vault "${vault()?.path ?? ""}"`;
  const connectDesktop = async () => {
    try {
      await api.claudeDesktopConnect();
      toast("Connected. Quit and reopen Claude Desktop, then ask it about your journal.");
      refetchClaude();
    } catch (e) { fail(e); }
  };
  const [shortcut, setShortcut] = createSignal("");
  const [autostart, setAutostart] = createSignal(false);
  api.autostartGet().then(setAutostart).catch(() => {});
  const [backingUp, setBackingUp] = createSignal(false);
  const backupNow = async () => {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const day = new Date().toISOString().slice(0, 10);
    const dest = await save({ title: "Save a backup of your vault", defaultPath: `${vault()?.name ?? "LTMS Vault"} backup ${day}.zip`, filters: [{ name: "Zip archive", extensions: ["zip"] }] });
    if (!dest) return;
    if (vault() && dest.startsWith(vault()!.path + "/")) return toast("Save the backup outside the vault folder", "error");
    setBackingUp(true);
    try {
      const b = await api.vaultBackup(dest);
      toast(`Backed up ${b.files} files (${(b.bytes / 1048576).toFixed(1)} MB)`);
      api.reveal(b.path);
    } catch (e) { fail(e); } finally { setBackingUp(false); }
  };
  const [recording, setRecording] = createSignal(false);
  api.captureShortcutGet().then(setShortcut).catch(() => {});
  const saveShortcut = async (accel: string) => {
    try { setShortcut(await api.captureShortcutSet(accel)); toast(accel ? `Quick capture is now ${prettyAccel(accel)}` : "Quick capture shortcut turned off"); }
    catch (e) { fail(e); }
  };
  // record a new shortcut: needs ⌘, ⌃ or ⌥ plus a key
  const onRecord = (e: KeyboardEvent) => {
    if (!recording()) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return setRecording(false);
    const key = e.code.startsWith("Key") ? e.code.slice(3) : e.code.startsWith("Digit") ? e.code.slice(5) : /^(Space|F\d+|Enter|Backquote|Slash|Period|Comma|Semicolon|Quote|Minus|Equal|BracketLeft|BracketRight)$/.test(e.code) ? e.code : null;
    if (!key || !(e.metaKey || e.ctrlKey || e.altKey)) return;
    const mods = [e.metaKey && "CommandOrControl", e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean);
    setRecording(false);
    saveShortcut([...mods, key].join("+"));
  };
  onMount(() => window.addEventListener("keydown", onRecord, true));
  onCleanup(() => window.removeEventListener("keydown", onRecord, true));
  const [busy, setBusy] = createSignal(false);
  const [lookOpen, setLookOpen] = createSignal(localStorage.getItem("ltms-appearance-open") !== "0");
  const toggleLook = () => { const v = !lookOpen(); setLookOpen(v); localStorage.setItem("ltms-appearance-open", v ? "1" : "0"); };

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

      <div class={"card fold" + (lookOpen() ? " open" : "")}>
        <button class="fold-h" aria-expanded={lookOpen()} onClick={() => toggleLook()}>
          <h3>Appearance</h3>
          <span class="fold-sum">{SKINS.find((x) => x.id === skin())?.name}{skinScheme() ? "" : ` · ${themePref() === "system" ? "Auto" : themePref() === "light" ? "Light" : "Dark"}`}</span>
          <ChevronDown class="fold-chev" size={16} />
        </button>
        <Show when={lookOpen()}>
        <Show when={!skinScheme()} fallback={<p>{SKINS.find((x) => x.id === skin())?.name} is always {skinScheme()}.</p>}>
          <p>Auto follows your Mac's light or dark mode.</p>
          <div class="seg">
            <button class={themePref() === "light" ? "on" : ""} onClick={() => setThemePref("light")}><G c="☀" /> Light</button>
            <button class={themePref() === "system" ? "on" : ""} onClick={() => setThemePref("system")}><G c="◐" /> Auto</button>
            <button class={themePref() === "dark" ? "on" : ""} onClick={() => setThemePref("dark")}><G c="☾" /> Dark</button>
          </div>
        </Show>
        <h4 class="fonts-h">Sidebar</h4>
        <div class="seg">
          <For each={SIDE_MODES}>{(m) => <button class={sideMode() === m.id ? "on" : ""} onClick={() => setSideMode(m.id)}>{m.label}</button>}</For>
        </div>
        <p style={{ margin: "6px 0 0" }}>"Open on hover" keeps it narrow until the pointer reaches the left edge. ⌘\ opens or collapses it.</p>
        <label class="check" style={{ margin: "10px 0 0" }}><input type="checkbox" checked={soundOn()} onChange={(e) => setSoundOn(e.currentTarget.checked)} /> Soft sounds when you check off habits, delete, copy a link or drop something</label>
        <div class="skins">
          <For each={SKINS}>
            {(t) => (
              <button class={skin() === t.id ? "on" : ""} onClick={() => setSkin(t.id)}>
                <div class="sw">{SWATCH[t.id].map((c) => <i style={{ background: c }} />)}</div>
                <div class="nm">{t.name}</div>
                <div class="ds">{t.desc}</div>
              </button>
            )}
          </For>
        </div>
        <h4 class="fonts-h">Font</h4>
        <Show when={skin() === "default"} fallback={<p class="faint">Font choices apply to the LTMS theme. {SKINS.find((x) => x.id === skin())?.name} uses its own typeface.</p>}>
          <div class="fonts">
            <For each={FONTS}>
              {(f) => (
                <button class={font() === f.id ? "on" : ""} onClick={() => setFont(f.id)} style={{ "font-family": f.stack }}>
                  <div class="aa">Aa</div>
                  <div class="nm">{f.name}</div>
                  <div class="ds">{f.desc}</div>
                </button>
              )}
            </For>
          </div>
        </Show>
        </Show>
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
        <h3>✳ Connect Claude</h3>
        <p>Let Claude read and update this vault: “add Dune to my books”, “log meditation”, “how was my week?”, “make me a recipe tracker”. Claude starts LTMS's built-in connection (an MCP server) and works on your files directly; it can create and change things but has no way to delete. Nothing leaves your Mac except what you send to Claude in that conversation.</p>
        <Show when={claude()}>
          {(c) => (
            <>
              <Show when={!c().installedInApplications}>
                <p style={{ color: "var(--rose)" }}>This copy of LTMS isn't in your Applications folder. Connect from the installed app so Claude keeps working after updates.</p>
              </Show>
              <div class="row" style={{ "flex-wrap": "wrap", "margin-bottom": "10px" }}>
                <b style={{ width: "120px" }}>Claude Desktop</b>
                <Show when={c().desktopFound} fallback={<span class="faint">Not installed on this Mac</span>}>
                  <span class={c().desktopConnected ? "" : "faint"} style={c().desktopConnected ? { color: "var(--green)" } : undefined}>{c().desktopConnected ? "✓ Connected" : "Not connected"}</span>
                  <button class="btn sm" onClick={connectDesktop}>{c().desktopConnected ? "Update connection" : "Connect"}</button>
                </Show>
              </div>
              <div class="row" style={{ "align-items": "flex-start" }}>
                <b style={{ width: "120px", "padding-top": "6px" }}>Claude Code</b>
                <div class="grow" style={{ "min-width": 0 }}>
                  <div class="path">{claudeCodeCmd()}</div>
                  <button class="btn sm" style={{ "margin-top": "6px" }} onClick={() => { navigator.clipboard.writeText(claudeCodeCmd()); toast("Copied. Paste it in Terminal."); }}>Copy command</button>
                </div>
              </div>
            </>
          )}
        </Show>
      </div>

      <div class="card">
        <h3>Quick capture</h3>
        <p>A shortcut that works in any app: it opens a small box that saves to your Notes inbox or today's journal. LTMS needs to be running for it to work. With the option below on, closing the window keeps LTMS in the menu bar (its icon at the top-right of the screen).</p>
        <div class="row" style={{ "flex-wrap": "wrap" }}>
          <button class={`btn kbd-rec ${recording() ? "rec" : ""}`} onClick={() => setRecording(!recording())} title="Click, then press the new shortcut">
            {recording() ? "Press keys…" : prettyAccel(shortcut()) || "Off"}
          </button>
          <button class="btn ghost" onClick={() => saveShortcut("CommandOrControl+Shift+Space")}>Reset to ⇧⌘Space</button>
          <button class="btn ghost" onClick={() => saveShortcut("")}>Turn off</button>
          <button class="btn" onClick={() => api.captureOpen()}>Try it</button>
        </div>
        <label class="check" style={{ "margin-top": "12px", "margin-bottom": 0 }}>
          <input type="checkbox" checked={!!autostart()} onChange={async (e) => { try { setAutostart(await api.autostartSet(e.currentTarget.checked)); } catch (err) { fail(err); } }} />
          Open LTMS when I log in (quietly, in the menu bar) so the shortcut always works
        </label>
        <label class="check" style={{ "margin-top": "6px", "margin-bottom": 0 }}>
          <input type="checkbox" checked={config().keepRunning !== false} onChange={async (e) => { try { setConfig(await api.setConfig({ keepRunning: e.currentTarget.checked })); } catch (err) { fail(err); } }} />
          Keep LTMS running in the menu bar when I close its window
        </label>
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
        <p>All your data lives in this folder as Markdown and CSV files. The <code>.ltms</code> folder inside holds the search index, layouts and caches; the index is rebuilt from your files whenever needed. A backup is a .zip of everything except the index.</p>
        <div class="path">{vault()?.path}</div>
        <div class="row" style={{ "margin-top": "12px", "flex-wrap": "wrap" }}>
          <button class="btn" onClick={() => api.reveal(vault()!.path)}>Show in Finder</button>
          <button class="btn" onClick={() => api.reveal(vault()!.path + "/Templates")}>Open Templates folder</button>
          <button class="btn" disabled={busy()} onClick={rebuild}>{busy() ? "Rebuilding…" : "↻ Rebuild index"}</button>
          <button class="btn" onClick={switchVault}>Open another vault…</button>
          <button class="btn" disabled={backingUp()} onClick={backupNow}>{backingUp() ? "Backing up…" : "⬇ Back up vault…"}</button>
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

/** "CommandOrControl+Shift+Space" → "⇧⌘Space" */
export function prettyAccel(a: string) {
  if (!a) return "";
  const parts = a.split("+");
  const key = parts.pop()!;
  const sym: Record<string, string> = { Control: "⌃", Alt: "⌥", Shift: "⇧", CommandOrControl: "⌘", Command: "⌘", Super: "⌘" };
  const order = ["Control", "Alt", "Shift", "CommandOrControl", "Command", "Super"];
  return parts.sort((x, y) => order.indexOf(x) - order.indexOf(y)).map((m) => sym[m] ?? m).join("") + key;
}
