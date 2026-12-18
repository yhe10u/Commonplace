import { createResource, createSignal, For, Show } from "solid-js";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type RecentVault, type VaultInfo } from "../lib/api";
import { fail, setVault } from "../lib/store";
import { ask } from "../components/Dialog";
import { G } from "../components/Icon";

/** Open a vault, asking first if the folder looks like a code project. */
export async function openVaultSafely(path: string, sample: boolean): Promise<VaultInfo | null> {
  try {
    return await api.openVault(path, sample);
  } catch (e) {
    if (String(e) !== "CODE_FOLDER") throw e;
    const ok = await ask({
      title: "This looks like a code project",
      message: `“${path.split("/").pop()}” has files like package.json or a .git folder. Your journal, notes and habits would be mixed in with its files.\n\nIt's usually better to pick or create an empty folder.`,
      ok: "Use it anyway",
    });
    return ok ? api.openVault(path, sample, true) : null;
  }
}

/** "3 days ago" for a recent vault. */
const ago = (iso: string) => {
  if (!iso) return "";
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  if (d < 30) return d === 1 ? "yesterday" : `${d} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

export default function Welcome(p: { defaultPath: string }) {
  const [recents, { refetch }] = createResource(() => api.vaultRecents());
  const [sample, setSample] = createSignal(true);
  const [busy, setBusy] = createSignal(false);

  const start = async (path: string | null, withSample: boolean) => {
    if (!path) return;
    setBusy(true);
    try {
      const v = await openVaultSafely(path, withSample);
      if (v) setVault(v);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const pick = async (withSample: boolean) => {
    const dir = await open({ directory: true, title: "Choose a folder for your vault" });
    await start(typeof dir === "string" ? dir : null, withSample);
  };

  const forget = async (e: MouseEvent, r: RecentVault) => {
    e.stopPropagation();
    try { await api.vaultForget(r.path); refetch(); } catch (err) { fail(err); }
  };

  return (
    <div class="welcome">
      <div class="box">
        <div class="logo" aria-label="Commonplace"><svg viewBox="18 30 60 46" width="30" height="24" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M22 38v18a14 14 0 0 0 14 14h24a14 14 0 0 0 14-14V38" stroke-width="5" /><circle cx="41" cy="50" r="10" stroke-width="3.5" /><circle cx="55" cy="50" r="10" stroke-width="3.5" /></svg></div>
        <h1>Your journal, habits and life, in one local vault.</h1>
        <p>
          Everything is stored as plain Markdown and CSV files in a folder you choose. No account, no cloud.
          You can open the same folder in Obsidian or any text editor.
        </p>
        <Show when={recents()?.length}>
          <div class="recents">
            <div class="recents-h">Recent vaults</div>
            <For each={recents()}>
              {(r) => (
                <div role="button" tabindex="0" class={`recent ${r.exists ? "" : "gone"}`} title={r.exists ? r.path : "This folder isn't there anymore"}
                  onClick={() => r.exists && !busy() && start(r.path, false)}>
                  <span class="recent-name">{r.name || r.path.split("/").pop()}</span>
                  <span class="recent-path">{r.exists ? r.path.replace(/^\/Users\/[^/]+/, "~") : "Not found"}</span>
                  <span class="recent-when">{ago(r.opened)}</span>
                  <button class="icon-btn recent-x" title="Remove from this list (the folder stays)" onClick={(e) => forget(e, r)}><G c="✕" /></button>
                </div>
              )}
            </For>
          </div>
        </Show>
        <button class="choice" disabled={busy()} onClick={() => start(p.defaultPath, sample())}>
          <span class="i"><G c="✦" /></span>
          <div><b>Create a new vault</b><small>{p.defaultPath.replace(/^\/Users\/[^/]+/, "~")}</small></div>
        </button>
        <button class="choice" disabled={busy()} onClick={() => pick(sample())}>
          <span class="i"><G c="📁" /></span>
          <div><b>Create in another folder…</b><small>Pick any folder, e.g. one in iCloud Drive</small></div>
        </button>
        <button class="choice" disabled={busy()} onClick={() => pick(false)}>
          <span class="i"><G c="↺" /></span>
          <div><b>Open an existing vault</b><small>A folder you used with Commonplace (or Obsidian) before</small></div>
        </button>
        <label class="check">
          <input type="checkbox" checked={sample()} onChange={(e) => setSample(e.currentTarget.checked)} />
          Add sample habits and journal entries so I can look around (you can delete them later)
        </label>
      </div>
    </div>
  );
}
