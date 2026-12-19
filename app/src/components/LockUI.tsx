// Locked notes: the global password, recovery key, unlock panel and auto-lock.
// The keys themselves live in the Rust side; this file only asks for passwords and shows state.
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Lock, LockOpen } from "lucide-solid";
import { api } from "../lib/api";
import { bump, fail, toast } from "../lib/store";
import { Modal } from "./ui";

export const [lockInfo, setLockInfo] = createSignal({ configured: false, unlocked: false });
export const refreshLock = async () => { try { setLockInfo(await api.lockStatus()); } catch { /* no vault yet */ } };

const AUTO_KEY = "cp-autolock";
export const AUTO_CHOICES = [1, 5, 15, 30];
const readAuto = () => { const n = Number(localStorage.getItem(AUTO_KEY)); return AUTO_CHOICES.includes(n) ? n : 5; };
export const [autoLockMinutes, setAutoLockSignal] = createSignal(readAuto());
export const setAutoLock = (m: number) => { localStorage.setItem(AUTO_KEY, String(m)); setAutoLockSignal(m); };

/** Lock everything now. Open notes save first, so nothing typed is lost. */
export async function lockNow() {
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
  onMount(() => {
    refreshLock();
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const t = window.setInterval(() => {
      if (lockInfo().unlocked && Date.now() - last > autoLockMinutes() * 60_000) lockNow();
    }, 5000);
    onCleanup(() => { clearInterval(t); events.forEach((e) => window.removeEventListener(e, touch)); });
  });
}

// ---------- dialogs, asked for from anywhere ----------

type Dlg = { kind: "setup" | "unlock" | "change" | "recovered"; done: (ok: boolean) => void } | null;
const [dlg, setDlg] = createSignal<Dlg>(null);
const open = (kind: NonNullable<Dlg>["kind"]) => new Promise<boolean>((done) => setDlg({ kind, done }));
const close = (ok: boolean) => { const d = dlg(); setDlg(null); d?.done(ok); };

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

export function LockHost() {
  return (
    <Show when={dlg()}>
      {(d) => (
        <>
          <Show when={d().kind === "setup"}><SetupDialog onDone={() => close(true)} onClose={() => close(false)} /></Show>
          <Show when={d().kind === "unlock"}>
            <Modal title="Unlock locked notes" onClose={() => close(false)} width={420}>
              <UnlockForm onUnlocked={() => close(true)} />
            </Modal>
          </Show>
          <Show when={d().kind === "change"}><ChangeDialog onDone={() => close(true)} onClose={() => close(false)} /></Show>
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
  const words = () => (phrase() ?? "").split(" ");
  return (
    <Modal title={phrase() ? "Your recovery key" : "Set up locked notes"} onClose={() => { if (!phrase()) p.onClose(); }} width={520}>
      <Show when={!phrase()} fallback={
        <>
          <p style={{ "margin-top": 0 }}>If you forget your password, these 24 words are the only way back in. Commonplace can't recover them for you, and neither can anyone else.</p>
          <div class="lk-words"><For each={words()}>{(w, i) => <span><i>{i() + 1}</i>{w}</span>}</For></div>
          <div class="acts" style={{ "margin-top": "10px" }}>
            <button class="btn sm" onClick={() => { navigator.clipboard.writeText(phrase()!); toast("Copied. Paste it somewhere safe, then clear your clipboard."); }}>Copy</button>
            <span class="faint" style={{ "font-size": "12px" }}>Write it down or keep it in another password manager.</span>
          </div>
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

// ---------- unlock ----------

export function UnlockForm(p: { onUnlocked: () => void }) {
  const [pw, setPw] = createSignal("");
  const [phrase, setPhrase] = createSignal("");
  const [recover, setRecover] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal("");
  const [reset, setReset] = createSignal(false);
  const go = async () => {
    setBusy(true); setErr("");
    try {
      if (recover()) { await api.lockUnlockRecovery(phrase()); await refreshLock(); setReset(true); }
      else { await api.lockUnlock(pw()); await refreshLock(); bump(); p.onUnlocked(); }
    } catch (e) { setErr(String(e).replace(/^Error: /, "")); } finally { setBusy(false); }
  };
  return (
    <>
      <Show when={!reset()} fallback={
        <ChangeForm needOld={false} intro="You're in. Choose a new password for locked notes."
          onDone={() => { bump(); p.onUnlocked(); }} onSkip={() => { bump(); p.onUnlocked(); }} />
      }>
        <Show when={!recover()} fallback={
          <>
            <p style={{ "margin-top": 0 }}>Type your 24-word recovery key, in order.</p>
            <textarea class="input" rows={4} value={phrase()} onInput={(e) => setPhrase(e.currentTarget.value)} placeholder="word1 word2 word3 …" ref={(el) => queueMicrotask(() => el.focus())} />
          </>
        }>
          <input class="input" type="password" placeholder="Password" value={pw()} onInput={(e) => setPw(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && go()} ref={(el) => queueMicrotask(() => el.focus())} />
        </Show>
        <Show when={err()}><div class="lk-err">{err()}</div></Show>
        <div class="acts" style={{ "justify-content": "space-between", "margin-top": "12px" }}>
          <button class="btn ghost sm" onClick={() => { setRecover(!recover()); setErr(""); }}>{recover() ? "Use my password" : "Forgot password?"}</button>
          <button class="btn pri" disabled={busy()} onClick={go}>{busy() ? "Unlocking…" : recover() ? "Unlock with recovery key" : "Unlock"}</button>
        </div>
      </Show>
    </>
  );
}

/** Shown in place of a locked note's text. */
export function LockedNote() {
  return (
    <div class="lk-note">
      <Lock size={22} />
      <h3>This note is locked</h3>
      <p class="faint">Its text is encrypted. Unlock to read and edit it. Locks again after {autoLockMinutes()} minutes without use.</p>
      <div class="lk-form"><UnlockForm onUnlocked={() => {}} /></div>
    </div>
  );
}

// ---------- change password ----------

function ChangeForm(p: { needOld: boolean; intro?: string; onDone: () => void; onSkip?: () => void }) {
  const [old, setOld] = createSignal("");
  const [pw, setPw] = createSignal("");
  const [pw2, setPw2] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal("");
  const go = async () => {
    if (pw().length < 8) return setErr("Use at least 8 characters.");
    if (pw() !== pw2()) return setErr("The two passwords don't match.");
    setBusy(true); setErr("");
    try { await api.lockChangePassword(p.needOld ? old() : null, pw()); toast("Password changed. Your recovery key still works."); p.onDone(); }
    catch (e) { setErr(String(e).replace(/^Error: /, "")); } finally { setBusy(false); }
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

// ---------- Settings card ----------

export function LockSettings() {
  onMount(refreshLock);
  return (
    <div class="card" style={{ padding: "16px 18px" }}>
      <h3 style={{ margin: "0 0 4px" }}>Locked notes</h3>
      <p class="faint" style={{ margin: "0 0 12px", "font-size": "12.5px" }}>
        Lock a note from its ⋯ menu. Its text is encrypted with your password; the title and tags stay readable. Locked notes are left out of search, the graph and what Claude can read.
      </p>
      <Show when={lockInfo().configured} fallback={<button class="btn pri" onClick={async () => { if (await requestSetup()) toast("Locked notes are ready. Lock a note from its ⋯ menu."); }}><Lock size={14} /> Set up locked notes</button>}>
        <div class="acts" style={{ "flex-wrap": "wrap" }}>
          <span class="lk-state">{lockInfo().unlocked ? <><LockOpen size={14} /> Unlocked</> : <><Lock size={14} /> Locked</>}</span>
          <Show when={lockInfo().unlocked} fallback={<button class="btn" onClick={() => requestUnlock()}>Unlock…</button>}>
            <button class="btn" onClick={lockNow}>Lock now</button>
          </Show>
          <button class="btn" onClick={() => requestChangePassword()}>Change password…</button>
          <label class="lk-auto">Lock after
            <select class="input" value={autoLockMinutes()} onChange={(e) => setAutoLock(Number(e.currentTarget.value))}>
              <For each={AUTO_CHOICES}>{(m) => <option value={m}>{m} min</option>}</For>
            </select>
            idle
          </label>
        </div>
      </Show>
    </div>
  );
}
