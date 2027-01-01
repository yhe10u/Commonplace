// Locked notes: the global password, recovery key, unlock panel and auto-lock.
// The keys themselves live in the Rust side; this file only asks for passwords and shows state.
import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Fingerprint, Lock, LockOpen } from "lucide-solid";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { api, type Note } from "../lib/api";
import { bump, fail, toast } from "../lib/store";
import { persistedFlag, persistedNumber } from "../lib/persisted";
import { Modal } from "./ui";

export const [lockInfo, setLockInfo] = createSignal({ configured: false, unlocked: false, soloOpen: 0, bioAvailable: false, bioEnabled: false, damaged: false });
export const refreshLock = async () => { try { setLockInfo(await api.lockStatus()); } catch { /* no vault yet */ } };

export const AUTO_CHOICES = [1, 5, 15, 30];
export const [autoLockMinutes, setAutoLock] = persistedNumber("cp-autolock", AUTO_CHOICES, 5);

// two more per-Mac choices, stored as 1 and 0
/** Newly locked notes also hide their title (the file is named by its id). */
export const [hideTitles, setHideTitles] = persistedFlag("cp-hide-titles", false, ["1", "0"]);
/** Keep the window out of screenshots and screen recordings while any locked note is open. */
export const [blockShots, setBlockShots] = persistedFlag("cp-block-shots", true, ["1", "0"]);

/** Lock everything now. Open notes save first, so nothing typed is lost. */
export async function lockNow() {
  // a private toggle being edited goes into its page first, so the page's own save includes it
  const sealing: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent("cp-seal-private", { detail: sealing }));
  await Promise.allSettled(sealing);
  const pending: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent("cp-before-lock", { detail: pending }));
  await Promise.allSettled(pending);
  try { await api.lockLock(); } catch (e) { fail(e); }
  await refreshLock();
  bump();
}

/** Lock after a quiet spell. Sleep and screen lock stop timers, so the first check after waking catches them. */
export function useAutoLock() {
  let last = Date.now();
  const touch = () => { last = Date.now(); };
  const events = ["pointerdown", "keydown", "wheel", "pointermove"] as const;
  // while a locked note is open, macOS is told not to include this window in screenshots or recordings
  createEffect(() => { api.setContentProtected(blockShots() && (lockInfo().unlocked || lockInfo().soloOpen > 0)).catch(() => {}); });
  onMount(() => {
    refreshLock();
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const t = window.setInterval(() => {
      if ((lockInfo().unlocked || lockInfo().soloOpen > 0) && Date.now() - last > autoLockMinutes() * 60_000) lockNow();
    }, 5000);
    onCleanup(() => { clearInterval(t); events.forEach((e) => window.removeEventListener(e, touch)); });
  });
}

// ---------- dialogs, asked for from anywhere ----------

type Dlg = { kind: "setup" | "unlock" | "change" | "solo"; path?: string; done: (r: any) => void } | null;
const [dlg, setDlg] = createSignal<Dlg>(null);
const open = (kind: NonNullable<Dlg>["kind"]) => new Promise<boolean>((done) => setDlg({ kind, done }));
const close = (r: any) => { const d = dlg(); setDlg(null); d?.done(r); };

/** Make sure locked notes are set up and unlocked; resolves false if the user backs out. */
export async function ensureUnlocked(): Promise<boolean> {
  await refreshLock();
  if (!lockInfo().configured && !(await open("setup"))) return false;
  await refreshLock();
  if (!lockInfo().unlocked && !(await open("unlock"))) return false;
  return lockInfo().unlocked;
}
export const requestSetup = () => open("setup");
export const requestUnlock = () => open("unlock");
export const requestChangePassword = () => open("change");
/** Ask for a password of its own for one note and lock it. Resolves with the locked note, or null if the user backs out. */
export const requestSoloLock = (path: string) => new Promise<Note | null>((done) => setDlg({ kind: "solo", path, done }));

export function LockHost() {
  return (
    <Show when={dlg()}>
      {(d) => (
        <>
          <Show when={d().kind === "setup"}><SetupDialog onDone={() => close(true)} onClose={() => close(false)} /></Show>
          <Show when={d().kind === "unlock"}>
            <Modal title="Unlock locked notes" onClose={() => close(false)} width={420}>
              <UnlockForm autoBio onUnlocked={() => close(true)} />
            </Modal>
          </Show>
          <Show when={d().kind === "change"}><ChangeDialog onDone={() => close(true)} onClose={() => close(false)} /></Show>
          <Show when={d().kind === "solo"}><SoloLockDialog path={d().path!} onDone={(n) => close(n)} onClose={() => close(null)} /></Show>
        </>
      )}
    </Show>
  );
}

// ---------- set up ----------

function SetupDialog(p: { onDone: () => void; onClose: () => void }) {
  const [pw, setPw] = createSignal("");
  const [pw2, setPw2] = createSignal("");
  const [phrase, setPhrase] = createSignal<string | null>(null);
  const [saved, setSaved] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal("");
  const submit = async () => {
    if (pw().length < 8) return setErr("Use at least 8 characters. A few random words make a strong password.");
    if (pw() !== pw2()) return setErr("The two passwords don't match.");
    setBusy(true); setErr("");
    try { setPhrase(await api.lockSetup(pw())); await refreshLock(); } catch (e) { setErr(String(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={phrase() ? "Your recovery key" : "Set up locked notes"} onClose={() => { if (!phrase()) p.onClose(); }} width={520}>
      <Show when={!phrase()} fallback={
        <>
          <p style={{ "margin-top": 0 }}>If you forget your password, these 24 words are the only way back in. Commonplace can't recover them for you, and neither can anyone else.</p>
          <PhraseBox phrase={phrase()!} />
          <label class="check" style={{ "margin-top": "14px" }}><input type="checkbox" checked={saved()} onChange={(e) => setSaved(e.currentTarget.checked)} /> I have saved my recovery key somewhere safe</label>
          <div class="acts" style={{ "justify-content": "flex-end", "margin-top": "12px" }}>
            <button class="btn pri" disabled={!saved()} onClick={() => { setPhrase(null); p.onDone(); }}>Done</button>
          </div>
        </>
      }>
        <p style={{ "margin-top": 0 }}>Choose one password for all locked notes. Locked notes are encrypted on this Mac: nobody reading your vault files, backups or synced copies can open them without it.</p>
        <div class="field"><label>Password</label><input class="input" type="password" value={pw()} onInput={(e) => setPw(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} /></div>
        <div class="field"><label>Repeat it</label><input class="input" type="password" value={pw2()} onInput={(e) => setPw2(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && submit()} /></div>
        <Show when={err()}><div class="lk-err">{err()}</div></Show>
        <p class="faint" style={{ "font-size": "12px" }}>Next you'll get a recovery key. The title, tags and type of a locked note stay readable; only its text is encrypted.</p>
        <div class="acts" style={{ "justify-content": "flex-end" }}>
          <button class="btn" onClick={p.onClose}>Cancel</button>
          <button class="btn pri" disabled={busy()} onClick={submit}>{busy() ? "Working…" : "Continue"}</button>
        </div>
      </Show>
    </Modal>
  );
}

function PhraseBox(p: { phrase: string }) {
  return (
    <>
      <div class="lk-words"><For each={p.phrase.split(" ")}>{(w, i) => <span><i>{i() + 1}</i>{w}</span>}</For></div>
      <div class="acts" style={{ "margin-top": "10px" }}>
        <button class="btn sm" onClick={() => { navigator.clipboard.writeText(p.phrase); toast("Copied. Paste it somewhere safe, then clear your clipboard."); }}>Copy</button>
        <span class="faint" style={{ "font-size": "12px" }}>Write it down or keep it in another password manager.</span>
      </div>
    </>
  );
}

// ---------- a note with its own password ----------

function SoloLockDialog(p: { path: string; onDone: (n: Note) => void; onClose: () => void }) {
  const [pw, setPw] = createSignal("");
  const [pw2, setPw2] = createSignal("");
  const [rec, setRec] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal("");
  const [done, setDone] = createSignal<{ note: Note; phrase: string } | null>(null);
  const [saved, setSaved] = createSignal(false);
  const submit = async () => {
    if (pw().length < 8) return setErr("Use at least 8 characters. A few random words make a strong password.");
    if (pw() !== pw2()) return setErr("The two passwords don't match.");
    setBusy(true); setErr("");
    try {
      const r = await api.noteLockSolo(p.path, pw(), rec(), hideTitles());
      await refreshLock();
      if (r.phrase) setDone({ note: r.note, phrase: r.phrase }); else p.onDone(r.note);
    } catch (e) { setErr(String(e).replace(/^Error: /, "")); } finally { setBusy(false); }
  };
  return (
    <Modal title={done() ? "This note's recovery key" : "Lock with its own password"} onClose={() => { if (!done()) p.onClose(); }} width={500}>
      <Show when={!done()} fallback={
        <>
          <p style={{ "margin-top": 0 }}>If you forget this note's password, these 24 words are the only way to open it. They work for this note only.</p>
          <PhraseBox phrase={done()!.phrase} />
          <label class="check" style={{ "margin-top": "14px" }}><input type="checkbox" checked={saved()} onChange={(e) => setSaved(e.currentTarget.checked)} /> I have saved this recovery key somewhere safe</label>
          <div class="acts" style={{ "justify-content": "flex-end", "margin-top": "12px" }}><button class="btn pri" disabled={!saved()} onClick={() => p.onDone(done()!.note)}>Done</button></div>
        </>
      }>
        <p style={{ "margin-top": 0 }}>This password opens only this note. It has nothing to do with your global password: forgetting one never affects the other.</p>
        <div class="field"><label>Password for this note</label><input class="input" type="password" value={pw()} onInput={(e) => setPw(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} /></div>
        <div class="field"><label>Repeat it</label><input class="input" type="password" value={pw2()} onInput={(e) => setPw2(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && submit()} /></div>
        <label class="check"><input type="checkbox" checked={rec()} onChange={(e) => setRec(e.currentTarget.checked)} /> Also make a recovery key for this note</label>
        <Show when={!rec()}><p class="faint" style={{ "font-size": "12px", margin: "4px 0 0" }}>Without one, a forgotten password means this note's text is gone for good.</p></Show>
        <Show when={err()}><div class="lk-err">{err()}</div></Show>
        <div class="acts" style={{ "justify-content": "flex-end", "margin-top": "12px" }}>
          <button class="btn" onClick={p.onClose}>Cancel</button>
          <button class="btn pri" disabled={busy()} onClick={submit}>{busy() ? "Locking…" : "Lock note"}</button>
        </div>
      </Show>
    </Modal>
  );
}

// ---------- unlock ----------

/** Unlock the vault (global password), or one note with its own password when `solo` is given. */
export function UnlockForm(p: { onUnlocked: (n?: Note) => void; solo?: { path: string; recovery: boolean; bio: boolean }; autoBio?: boolean }) {
  const [pw, setPw] = createSignal("");
  const [phrase, setPhrase] = createSignal("");
  const [recover, setRecover] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal("");
  const [reset, setReset] = createSignal<Note | null | "global">(null);
  const [useBio, setUseBio] = createSignal(false);
  const bioReady = () => (p.solo ? p.solo.bio : lockInfo().bioEnabled) && lockInfo().bioAvailable;
  const offerBio = () => lockInfo().bioAvailable && !(p.solo ? p.solo.bio : lockInfo().bioEnabled);
  /** After a password unlock, turn Touch ID on if asked. A failure here never blocks the unlock itself. */
  const maybeEnable = async () => {
    if (!useBio()) return;
    try { await (p.solo ? api.noteBioEnable(p.solo.path) : api.lockBioEnable()); await refreshLock(); toast("Touch ID is on. It asks for your password again after 48 hours or a restart."); }
    catch (e) { toast(String(e).replace(/^Error: /, "")); }
  };
  const goBio = async () => {
    setBusy(true); setErr("");
    try {
      if (p.solo) { const n = await api.noteUnlockSoloBio(p.solo.path); await refreshLock(); bump(); p.onUnlocked(n); }
      else { await api.lockUnlockBio(); await refreshLock(); bump(); p.onUnlocked(); }
    } catch (e) { setErr(String(e).replace(/^Error: /, "")); await refreshLock(); } finally { setBusy(false); }
  };
  onMount(() => { if (p.autoBio && bioReady()) goBio(); });
  const go = async () => {
    setBusy(true); setErr("");
    try {
      if (recover()) {
        if (p.solo) setReset(await api.noteUnlockSoloRecovery(p.solo.path, phrase()));
        else { await api.lockUnlockRecovery(phrase()); setReset("global"); }
        await refreshLock();
      } else if (p.solo) {
        const n = await api.noteUnlockSolo(p.solo.path, pw());
        await maybeEnable(); await refreshLock(); bump(); p.onUnlocked(n);
      } else { await api.lockUnlock(pw()); await maybeEnable(); await refreshLock(); bump(); p.onUnlocked(); }
    } catch (e) { setErr(String(e).replace(/^Error: /, "")); } finally { setBusy(false); }
  };
  const finish = () => { const r = reset(); bump(); p.onUnlocked(r && r !== "global" ? r : undefined); };
  const canRecover = () => !p.solo || p.solo.recovery;
  return (
    <>
      <Show when={!reset()} fallback={
        <ChangeForm needOld={false} intro="You're in. Choose a new password."
          submit={(_o, n) => (p.solo ? api.noteChangeSoloPassword(p.solo.path, null, n) : api.lockChangePassword(null, n))}
          onDone={finish} onSkip={finish} />
      }>
        <Show when={bioReady() && !recover()}>
          <button class="btn pri lk-bio" disabled={busy()} onClick={goBio}><Fingerprint size={16} /> Unlock with Touch ID</button>
          <div class="lk-or faint">or use your password</div>
        </Show>
        <Show when={!recover()} fallback={
          <>
            <p style={{ "margin-top": 0 }}>Type the 24-word recovery key, in order.</p>
            <textarea class="input" rows={4} value={phrase()} onInput={(e) => setPhrase(e.currentTarget.value)} placeholder="word1 word2 word3 …" ref={(el) => queueMicrotask(() => el.focus())} />
          </>
        }>
          <input class="input" type="password" placeholder="Password" value={pw()} onInput={(e) => setPw(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && go()} ref={(el) => queueMicrotask(() => el.focus())} />
        </Show>
        <Show when={err()}><div class="lk-err">{err()}</div></Show>
        <Show when={offerBio() && !recover()}>
          <label class="check" style={{ "margin-top": "8px" }}><input type="checkbox" checked={useBio()} onChange={(e) => setUseBio(e.currentTarget.checked)} /> <Fingerprint size={13} /> Use Touch ID next time</label>
        </Show>
        <div class="acts" style={{ "justify-content": "space-between", "margin-top": "12px" }}>
          <Show when={canRecover()} fallback={<span class="faint" style={{ "font-size": "12px", "max-width": "200px" }}>This note has no recovery key.</span>}>
            <button class="btn ghost sm" onClick={() => { setRecover(!recover()); setErr(""); }}>{recover() ? "Use my password" : "Forgot password?"}</button>
          </Show>
          <button class="btn pri" disabled={busy()} onClick={go}>{busy() ? "Unlocking…" : recover() ? "Unlock with recovery key" : "Unlock"}</button>
        </div>
      </Show>
    </>
  );
}

/** Shown in place of a locked note's text. */
export function LockedNote(p: { note: Note; onUnlocked: () => void }) {
  const solo = () => p.note.lock === "solo";
  return (
    <div class="lk-note">
      <Lock size={22} />
      <h3>This note is locked</h3>
      <p class="faint">
        {solo() ? "Its text is encrypted with a password of its own." : "Its text is encrypted with your locked-notes password."} Locks again after {autoLockMinutes()} minutes without use.
      </p>
      <div class="lk-form">
        <UnlockForm solo={solo() ? { path: p.note.path, recovery: p.note.recovery, bio: p.note.bio } : undefined} onUnlocked={p.onUnlocked} />
      </div>
    </div>
  );
}

// ---------- change password ----------

function ChangeForm(p: { needOld: boolean; intro?: string; submit?: (old: string | null, pw: string) => Promise<void>; onDone: () => void; onSkip?: () => void }) {
  const [old, setOld] = createSignal("");
  const [pw, setPw] = createSignal("");
  const [pw2, setPw2] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal("");
  const go = async () => {
    if (pw().length < 8) return setErr("Use at least 8 characters.");
    if (pw() !== pw2()) return setErr("The two passwords don't match.");
    setBusy(true); setErr("");
    try {
      const o = p.needOld ? old() : null;
      await (p.submit ? p.submit(o, pw()) : api.lockChangePassword(o, pw()));
      toast("Password changed. The recovery key still works.");
      p.onDone();
    } catch (e) { setErr(String(e).replace(/^Error: /, "")); } finally { setBusy(false); }
  };
  return (
    <>
      <Show when={p.intro}><p style={{ "margin-top": 0 }}>{p.intro}</p></Show>
      <Show when={p.needOld}><div class="field"><label>Current password</label><input class="input" type="password" value={old()} onInput={(e) => setOld(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} /></div></Show>
      <div class="field"><label>New password</label><input class="input" type="password" value={pw()} onInput={(e) => setPw(e.currentTarget.value)} /></div>
      <div class="field"><label>Repeat it</label><input class="input" type="password" value={pw2()} onInput={(e) => setPw2(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && go()} /></div>
      <Show when={err()}><div class="lk-err">{err()}</div></Show>
      <div class="acts" style={{ "justify-content": "flex-end" }}>
        <Show when={p.onSkip}><button class="btn" onClick={p.onSkip}>Not now</button></Show>
        <button class="btn pri" disabled={busy()} onClick={go}>{busy() ? "Working…" : "Change password"}</button>
      </div>
    </>
  );
}

function ChangeDialog(p: { onDone: () => void; onClose: () => void }) {
  return <Modal title="Change locked-notes password" onClose={p.onClose} width={420}><ChangeForm needOld onDone={p.onDone} /></Modal>;
}

/** Change the password of one note that has its own. */
export function ChangeSoloDialog(p: { path: string; onClose: () => void }) {
  return (
    <Modal title="Change this note's password" onClose={p.onClose} width={420}>
      <ChangeForm needOld submit={(o, n) => api.noteChangeSoloPassword(p.path, o, n)} onDone={p.onClose} />
    </Modal>
  );
}

// ---------- Settings card ----------

/** Import logins from a CSV export. They arrive locked; the CSV itself holds passwords in plain text. */
async function importLogins() {
  if (!(await ensureUnlocked())) return;
  try {
    const path = await pickFile({ multiple: false, filters: [{ name: "Password export (CSV)", extensions: ["csv"] }] });
    if (typeof path !== "string") return;
    const r = await api.loginsImport(path, hideTitles());
    bump();
    toast(`Imported ${r.created} login${r.created === 1 ? "" : "s"}${r.skipped ? `, skipped ${r.skipped} empty` : ""}. Now delete that CSV file: it holds your passwords in plain text.`);
    api.reveal(path).catch(() => {});
  } catch (e) { fail(e); }
}

export function LockSettings() {
  onMount(refreshLock);
  return (
    <div class="card" style={{ padding: "16px 18px" }}>
      <h3 style={{ margin: "0 0 4px" }}>Locked notes</h3>
      <p class="faint" style={{ margin: "0 0 12px", "font-size": "12.5px" }}>
        Lock a note from its ⋯ menu, with this password or one of its own. The text is encrypted; the title and tags stay readable. Locked notes are left out of search, the graph and what Claude can read.
      </p>
      <Show when={lockInfo().damaged}>
        <p class="rel-err" style={{ margin: "0 0 12px" }}>The lock file in this vault (.commonplace/keys.json) is damaged and has no good copy. Your locked notes are untouched. Restore keys.json from a backup of the vault; setting up again would make them permanently unreadable.</p>
      </Show>
      <Show when={lockInfo().configured} fallback={<button class="btn pri" onClick={async () => { if (await requestSetup()) toast("Locked notes are ready. Lock a note from its ⋯ menu."); }}><Lock size={14} /> Set up locked notes</button>}>
        <div class="acts" style={{ "flex-wrap": "wrap" }}>
          <span class="lk-state">{lockInfo().unlocked ? <><LockOpen size={14} /> Unlocked</> : <><Lock size={14} /> Locked</>}</span>
          <Show when={lockInfo().unlocked} fallback={<button class="btn" onClick={() => requestUnlock()}>Unlock…</button>}>
            <button class="btn" onClick={lockNow}>Lock now</button>
          </Show>
          <button class="btn" onClick={() => requestChangePassword()}>Change password…</button>
          <button class="btn" onClick={importLogins} title="Add logins from a Chrome, 1Password or Bitwarden CSV export">Import logins…</button>
          <Show when={lockInfo().bioAvailable}>
            <Show when={lockInfo().bioEnabled} fallback={
              <button class="btn" disabled={!lockInfo().unlocked} title={lockInfo().unlocked ? "" : "Unlock first"} onClick={async () => { try { await api.lockBioEnable(); await refreshLock(); toast("Touch ID is on for locked notes."); } catch (e) { fail(e); } }}><Fingerprint size={14} /> Turn on Touch ID</button>
            }>
              <button class="btn" onClick={async () => { await api.lockBioDisable(); await refreshLock(); }}><Fingerprint size={14} /> Turn off Touch ID</button>
            </Show>
          </Show>
          <label class="lk-auto">Lock after
            <select class="input" value={autoLockMinutes()} onChange={(e) => setAutoLock(Number(e.currentTarget.value))}>
              <For each={AUTO_CHOICES}>{(m) => <option value={m}>{m} min</option>}</For>
            </select>
            idle
          </label>
        </div>
      </Show>
      <div class="lk-prefs">
        <label class="check"><input type="checkbox" checked={hideTitles()} onChange={(e) => setHideTitles(e.currentTarget.checked)} /> Hide the title of notes I lock from now on <span class="faint">(the file is named by an id; the title is encrypted too)</span></label>
        <label class="check"><input type="checkbox" checked={blockShots()} onChange={(e) => setBlockShots(e.currentTarget.checked)} /> Keep Commonplace out of screenshots and screen recordings while a locked note is open</label>
      </div>
      <Show when={lockInfo().configured && lockInfo().bioAvailable}>
        <p class="faint" style={{ margin: "12px 0 0", "font-size": "12px" }}>
          Touch ID keeps the key in your login Keychain, so it is protected by your Mac login rather than only by your password. It asks for the password again after 48 hours, after a restart, or if your fingerprints change.
        </p>
      </Show>
    </div>
  );
}
