import { createSignal } from "solid-js";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type VaultInfo } from "../lib/api";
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

export default function Welcome(p: { defaultPath: string }) {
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

  return (
    <div class="welcome">
      <div class="box">
        <div class="logo">L</div>
        <h1>Your journal, habits and life, in one local vault.</h1>
        <p>
          Everything is stored as plain Markdown and CSV files in a folder you choose. No account, no cloud.
          You can open the same folder in Obsidian or any text editor.
        </p>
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
          <div><b>Open an existing vault</b><small>A folder you used with LTMS (or Obsidian) before</small></div>
        </button>
        <label class="check">
          <input type="checkbox" checked={sample()} onChange={(e) => setSample(e.currentTarget.checked)} />
          Add sample habits and journal entries so I can look around (you can delete them later)
        </label>
      </div>
    </div>
  );
}
