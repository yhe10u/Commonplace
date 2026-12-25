import { createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { today } from "../lib/dates";
import { openVaultSafely } from "./Welcome";
import { bump, config, fail, FONTS, font, setConfig, setFont, setSideMode, setSkin, setThemePref, setVault, SIDE_MODES, sideMode, skin, type SideMode, skinScheme, SKINS, themePref, toast, vault, type Skin, setShowToolbar, showToolbar } from "../lib/store";
import { G, Ico, iconPacks, iconStyle, refreshIconPacks, setIconStyle } from "../components/Icon";
import { ask, askText } from "../components/Dialog";
import { ChevronDown } from "lucide-solid";
import { Counts } from "../components/Counts";
import { LockSettings } from "../components/LockUI";
import { BULLET_STYLES, bulletStyle, setBulletStyle } from "../lib/bullets";
import Shortcuts from "../components/Shortcuts";
import { getVersion } from "@tauri-apps/api/app";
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

const ICON_SAMPLE = ["📓", "📚", "💧", "🏋️", "🧘", "🎬", "🎧", "🎮", "💰", "🌱", "✈️", "🎓"];

export default function Settings() {
  const [version] = createResource(() => getVersion().catch(() => ""));
  const [counts] = createResource(() => api.journalStats(today()).catch(() => null));
  const [notes] = createResource(() => api.noteCounts().catch(() => null));
  const [mods] = createResource(() => api.modules().catch(() => []));
  const importIcons = async () => {
    const dir = await open({ directory: true, title: "Choose a folder of icons (.svg, .png, .jpg, .webp)" });
    if (typeof dir !== "string") return;
    const name = await askText({ title: "Name this icon pack", placeholder: "e.g. My icons", value: dir.split("/").pop() ?? "", ok: "Import" });
    if (!name) return;
    try {
      const p = await api.iconPackImport(dir, name);
      await refreshIconPacks();
      toast(`Imported ${p.icons.length} icons as “${p.name}”. Pick them in any icon picker, or use the pack as your icon style.`);
    } catch (e) { fail(e); }
  };
  const removePack = async (name: string) => {
    if (!(await ask({ title: `Remove “${name}”?`, message: "Its icons are deleted from this vault. Habits and collections that use them fall back to a Commonplace icon.", ok: "Remove", danger: true }))) return;
    try {
      await api.iconPackRemove(name);
      if (iconStyle() === `pack:${name}`) setIconStyle("cp");
      await refreshIconPacks();
    } catch (e) { fail(e); }
  };
  const [name, setName] = createSignal<string>(config().name ?? "");
  const [tmdb, setTmdb] = createSignal<string>(config().tmdbKey ?? "");
  const [claude, { refetch: refetchClaude }] = createResource(() => api.claudeStatus());
  const claudeCodeCmd = () => `claude mcp add commonplace --scope user -- "${claude()?.exe ?? "/Applications/Commonplace.app/Contents/MacOS/commonplace"}" mcp --vault "${vault()?.path ?? ""}"`;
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
    const dest = await save({ title: "Save a backup of your vault", defaultPath: `${vault()?.name ?? "Commonplace Vault"} backup ${day}.zip`, filters: [{ name: "Zip archive", extensions: ["zip"] }] });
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
  const [lookOpen, setLookOpen] = createSignal(localStorage.getItem("cp-appearance-open") !== "0");
  const [hoverFont, setHoverFont] = createSignal<string | null>(null);
  const [hoverSide, setHoverSide] = createSignal<SideMode | null>(null);
  const previewFont = () => FONTS.find((f) => f.id === (skin() === "default" ? hoverFont() ?? font() : "")) ?? { id: "", name: "", desc: "", stack: "var(--serif)" };
  const previewSide = () => hoverSide() ?? sideMode();
  const toggleLook = () => { const v = !lookOpen(); setLookOpen(v); localStorage.setItem("cp-appearance-open", v ? "1" : "0"); };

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
      <div class="top"><div><h1>Settings</h1><Counts items={[version() && `v${version()}`, [counts()?.entries ?? 0, "journal entry|journal entries"], [notes()?.total ?? 0, "note|notes"], [mods()?.length ?? 0, "collection|collections"]]} /></div></div>

      <LockSettings />

      <div class={"card fold" + (lookOpen() ? " open" : "")}>
        <button class="fold-h" aria-expanded={lookOpen()} onClick={() => toggleLook()}>
          <h3>Appearance</h3>
          <span class="fold-sum">{SKINS.find((x) => x.id === skin())?.name}{skinScheme() ? "" : ` — ${themePref() === "system" ? "Auto" : themePref() === "light" ? "Light" : "Dark"}`}</span>
          <ChevronDown class="fold-chev" size={16} />
        </button>
        <Show when={lookOpen()}>
        <div class="look">
          <div class="look-opts">
            <div class="look-row">
              <span class="look-k">Mode</span>
              <Show when={!skinScheme()} fallback={<span class="faint look-note">{SKINS.find((x) => x.id === skin())?.name} is always {skinScheme()}.</span>}>
                <div class="seg sm">
                  <button class={themePref() === "light" ? "on" : ""} onClick={() => setThemePref("light")}><G c="☀" /> Light</button>
                  <button class={themePref() === "system" ? "on" : ""} title="Follows your Mac's light or dark mode" onClick={() => setThemePref("system")}><G c="◐" /> Auto</button>
                  <button class={themePref() === "dark" ? "on" : ""} onClick={() => setThemePref("dark")}><G c="☾" /> Dark</button>
                </div>
              </Show>
            </div>
            <div class="look-row">
              <span class="look-k">Theme</span>
              <div class="opt-list">
                <For each={SKINS}>
                  {(t) => (
                    <button class={`opt ${skin() === t.id ? "on" : ""}`} title={t.desc} onClick={() => setSkin(t.id)}>
                      <span class="opt-sw">{SWATCH[t.id].slice(0, 3).map((c) => <i style={{ background: c }} />)}</span>{t.name}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <div class="look-row">
              <span class="look-k">Bullets</span>
              <div class="opt-list">
                <For each={BULLET_STYLES}>
                  {(b) => (
                    <button class={`opt ${bulletStyle() === b.id ? "on" : ""}`} title={`Lists in journal and notes: ${b.glyphs.join(" ")}`} onClick={() => setBulletStyle(b.id)}>
                      <span class="opt-bl">{b.glyphs.join(" ")}</span> {b.label}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <div class="look-row">
              <span class="look-k">Font</span>
              <Show when={skin() === "default"} fallback={<span class="faint look-note">Font choices apply to the Commonplace theme. {SKINS.find((x) => x.id === skin())?.name} uses its own typeface.</span>}>
                <div class="opt-list" onMouseLeave={() => setHoverFont(null)}>
                  <For each={FONTS}>
                    {(f) => (
                      <button class={`opt ${font() === f.id ? "on" : ""}`} style={{ "font-family": f.stack }} title={f.desc}
                        onMouseEnter={() => setHoverFont(f.id)} onFocus={() => setHoverFont(f.id)} onClick={() => setFont(f.id)}>{f.name}</button>
                    )}
                  </For>
                </div>
              </Show>
            </div>
            <div class="look-row">
              <span class="look-k">Sidebar</span>
              <div class="seg sm" onMouseLeave={() => setHoverSide(null)}>
                <For each={SIDE_MODES}>{(m) => <button class={sideMode() === m.id ? "on" : ""} onMouseEnter={() => setHoverSide(m.id)} onClick={() => setSideMode(m.id)}>{m.label}</button>}</For>
              </div>
            </div>
            <div class="look-row">
              <span class="look-k">Icons</span>
              <div class="icon-style">
                <div class="seg sm">
                  <For each={[["cp", "Commonplace"], ["emoji", "Emoji"], ["lucide", "Lucide"], ...iconPacks().map((p) => [`pack:${p.name}`, p.name])]}>
                    {([id, label]) => <button class={iconStyle() === id ? "on" : ""} onClick={() => setIconStyle(id)}>{label}</button>}
                  </For>
                </div>
                <div class="icon-sample" title="How habit and collection icons look">
                  <For each={ICON_SAMPLE}>{(v) => <Ico v={v} size={18} />}</For>
                </div>
                <p class="faint">How habits, collections and templates show their icons. Emojis in your files stay as they are; this only changes how they're drawn. An imported pack replaces icons it has a file for (e.g. <code>book.svg</code>), and Commonplace icons fill in the rest.</p>
                <div class="row" style={{ gap: "8px", "flex-wrap": "wrap" }}>
                  <button class="btn" onClick={importIcons}><G c="＋" /> Import a folder of icons…</button>
                  <For each={iconPacks()}>
                    {(p) => <span class="chip">{p.name} — {p.icons.length}<button class="icon-btn" title={`Remove ${p.name}`} onClick={() => removePack(p.name)}><G c="✕" size={12} /></button></span>}
                  </For>
                </div>
              </div>
            </div>
            <div class="look-row">
              <span class="look-k">Formatting bar</span>
              <label class="check"><input type="checkbox" checked={showToolbar()} onChange={(e) => setShowToolbar(e.currentTarget.checked)} /> Show text formatting buttons above the journal, notes and collection pages</label>
            </div>
            <div class="look-row">
              <span class="look-k">Sounds</span>
              <label class="check"><input type="checkbox" checked={soundOn()} onChange={(e) => setSoundOn(e.currentTarget.checked)} /> Soft sounds for check-offs, deletes, copied links and drops</label>
            </div>
          </div>

          {/* one preview of the whole look: hovering a font or sidebar option shows it here first */}
          <div class="look-prev">
            <div class={`pv-win pv-${previewSide()}`}>
              <div class="pv-side">
                <div class="pv-dots"><i /><i /><i /></div>
                <For each={["Home", "Journal", "Notes", "Habits"]}>
                  {(l, i) => <div class={`pv-nav ${i() === 1 ? "on" : ""}`}><b /><span>{l}</span></div>}
                </For>
              </div>
              <div class="pv-main" style={{ "font-family": previewFont().stack }}>
                <div class="pv-date">Wednesday, December 16</div>
                <div class="pv-title">A quiet, good day</div>
                <p class="pv-body">Walked for almost two hours with no plan. Felt the week finally leave my shoulders.</p>
                <div class="pv-chips"><span>#rest</span><span>#walks</span></div>
              </div>
            </div>
            <div class="pv-cap">
              <span>{skin() === "default" ? previewFont().name : SKINS.find((x) => x.id === skin())?.name}</span>
              <span class="faint">{previewSide() === "auto" ? "Sidebar opens when the pointer reaches the left edge" : previewSide() === "collapsed" ? "Sidebar stays narrow (⌘\\ to open)" : "Sidebar stays open (⌘\\ to collapse)"}</span>
            </div>
          </div>
        </div>
        </Show>
      </div>

      <div class="card">
        <h3>Your name</h3>
        <p>Used in the greeting on Home.</p>
        <div class="row">
          <input class="input" style={{ width: "260px" }} value={name()} data-unsent={config().name ?? ""} placeholder="e.g. Sam" onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && saveName()} />
          <button class="btn" onClick={saveName}>Save</button>
        </div>
      </div>

      <div class="card">
        <h3>✳ Connect Claude</h3>
        <p>Let Claude read and update this vault: “add Dune to my books”, “log meditation”, “how was my week?”, “make me a recipe tracker”. Claude starts Commonplace's built-in connection (an MCP server) and works on your files directly; it can create and change things but has no way to delete. Nothing leaves your Mac except what you send to Claude in that conversation.</p>
        <Show when={claude()}>
          {(c) => (
            <>
              <Show when={!c().installedInApplications}>
                <p style={{ color: "var(--rose)" }}>This copy of Commonplace isn't in your Applications folder. Connect from the installed app so Claude keeps working after updates.</p>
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
        <p>A shortcut that works in any app: it opens a small box that saves to your Notes inbox or today's journal. Commonplace needs to be running for it to work. With the option below on, closing the window keeps Commonplace in the menu bar (its icon at the top-right of the screen).</p>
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
          Open Commonplace when I log in (quietly, in the menu bar) so the shortcut always works
        </label>
        <label class="check" style={{ "margin-top": "6px", "margin-bottom": 0 }}>
          <input type="checkbox" checked={config().keepRunning !== false} onChange={async (e) => { try { setConfig(await api.setConfig({ keepRunning: e.currentTarget.checked })); } catch (err) { fail(err); } }} />
          Keep Commonplace running in the menu bar when I close its window
        </label>
      </div>

      <div class="card">
        <h3>Movie posters (optional)</h3>
        <p>Book, anime and TV show lookups work without setup. For movie posters, paste a free API key from TMDB (themoviedb.org → Settings → API). Without it, movie lookups use Wikipedia and have no posters. The key is stored on this Mac only, not in your vault.</p>
        <div class="row">
          <input class="input" style={{ width: "340px" }} type="password" data-unsent={config().tmdbKey ?? ""} placeholder="TMDB API key (v3)" value={tmdb()} onInput={(e) => setTmdb(e.currentTarget.value)} />
          <button class="btn" onClick={async () => { try { setConfig(await api.setConfig({ tmdbKey: tmdb().trim() })); toast(tmdb().trim() ? "Saved. Movie lookups now use TMDB." : "Removed"); } catch (e) { fail(e); } }}>Save</button>
        </div>
      </div>

      <div class="card">
        <h3>Vault</h3>
        <p>All your data lives in this folder as Markdown and CSV files. The <code>.commonplace</code> folder inside holds the search index, layouts and caches; the index is rebuilt from your files whenever needed. A backup is a .zip of everything except the index.</p>
        <div class="path">{vault()?.path}</div>
        <div class="row" style={{ "margin-top": "12px", "flex-wrap": "wrap" }}>
          <button class="btn" onClick={() => api.reveal(vault()!.path)}>Show in Finder</button>
          <button class="btn" onClick={() => api.reveal(vault()!.path + "/Templates")}>Open Templates folder</button>
          <button class="btn" disabled={busy()} onClick={rebuild}>{busy() ? "Rebuilding…" : "↻ Rebuild index"}</button>
          <button class="btn" onClick={switchVault}>Open another vault…</button>
          <button class="btn" disabled={backingUp()} onClick={backupNow}>{backingUp() ? "Backing up…" : "⬇ Back up vault…"}</button>
        </div>
      </div>

      <Shortcuts quickCapture={prettyAccel(shortcut())} />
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
