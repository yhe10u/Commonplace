// The Login form: website, username, password, one-time code. Lives above a login note's free-form notes.
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { Copy, Eye, EyeOff, ExternalLink, KeyRound, RefreshCw } from "lucide-solid";
import { api } from "../lib/api";
import { defaultGen, entropyBits, generatePassword, parseTotp, strengthWord, totpCode, type GenOptions, type LoginFields } from "../lib/logins";
import { fail, toast } from "../lib/store";
import { Modal } from "./ui";

const CLEAR_AFTER = 30;
/** Copy a secret; the clipboard is cleared 30 seconds later unless something else was copied. */
export async function copySecret(text: string, what: string) {
  try { await api.clipboardCopySecret(text, CLEAR_AFTER); toast(`${what} copied. The clipboard clears in ${CLEAR_AFTER} seconds.`); } catch (e) { fail(e); }
}

export function GeneratorDialog(p: { onUse: (pw: string) => void; onClose: () => void }) {
  const [o, setO] = createSignal<GenOptions>(defaultGen());
  const [pw, setPw] = createSignal(generatePassword(defaultGen()));
  const regen = (next: GenOptions) => { setO(next); setPw(generatePassword(next)); };
  const bits = () => entropyBits(o());
  const Tog = (k: "lower" | "upper" | "digits" | "symbols" | "noAmbiguous", label: string) => (
    <label class="check"><input type="checkbox" checked={o()[k]} onChange={(e) => regen({ ...o(), [k]: e.currentTarget.checked })} /> {label}</label>
  );
  return (
    <Modal title="Generate a password" onClose={p.onClose} width={460}>
      <div class="lg-out"><code>{pw() || "Pick at least one kind of character"}</code>
        <button class="icon-btn" title="New password" onClick={() => regen(o())}><RefreshCw size={15} /></button>
      </div>
      <div class="lg-meter"><i style={{ width: `${Math.min(100, (bits() / 128) * 100)}%` }} /></div>
      <div class="faint" style={{ "font-size": "12px", margin: "4px 0 12px" }}>{strengthWord(bits())} — about {bits()} bits</div>
      <div class="field">
        <label>Length: {o().length}</label>
        <input type="range" min="8" max="64" value={o().length} onInput={(e) => regen({ ...o(), length: Number(e.currentTarget.value) })} />
      </div>
      <div class="lg-opts">{Tog("lower", "a–z")}{Tog("upper", "A–Z")}{Tog("digits", "0–9")}{Tog("symbols", "!@#$")}{Tog("noAmbiguous", "Avoid look-alikes (O, 0, l, 1)")}</div>
      <div class="acts" style={{ "justify-content": "flex-end", "margin-top": "14px" }}>
        <button class="btn" onClick={() => copySecret(pw(), "Password")}><Copy size={14} /> Copy</button>
        <button class="btn pri" disabled={!pw()} onClick={() => { p.onUse(pw()); p.onClose(); }}>Use this password</button>
      </div>
    </Modal>
  );
}

function TotpRow(p: { secret: string }) {
  const spec = createMemo(() => parseTotp(p.secret));
  const [code, setCode] = createSignal("");
  const [left, setLeft] = createSignal(0);
  const [err, setErr] = createSignal("");
  const tick = async () => {
    const s = spec();
    if (!s) { setCode(""); setErr(""); return; }
    try { setCode(await totpCode(s)); setErr(""); setLeft(s.period - (Math.floor(Date.now() / 1000) % s.period)); }
    catch (e) { setCode(""); setErr(String((e as Error).message ?? e)); }
  };
  createEffect(() => { p.secret; tick(); });
  const t = window.setInterval(tick, 1000);
  onCleanup(() => clearInterval(t));
  return (
    <Show when={spec()}>
      <div class="lf-totp">
        <Show when={code()} fallback={<span class="lk-err" style={{ margin: 0 }}>{err()}</span>}>
          <code class="lf-code">{code().replace(/(\d{3})(\d+)/, "$1 $2")}</code>
          <span class="faint" style={{ "font-size": "12px" }}>refreshes in {left()}s</span>
          <button class="icon-btn" title="Copy code" onClick={() => copySecret(code(), "Code")}><Copy size={14} /></button>
        </Show>
      </div>
    </Show>
  );
}

export function LoginForm(p: { value: LoginFields; onChange: (f: LoginFields) => void }) {
  const [show, setShow] = createSignal(false);
  const [gen, setGen] = createSignal(false);
  const set = (k: keyof LoginFields, v: string) => p.onChange({ ...p.value, [k]: v });
  const link = () => { const u = p.value.url.trim(); return /^https?:\/\//i.test(u) ? u : u ? `https://${u}` : ""; };
  return (
    <div class="lf">
      <div class="lf-row"><span class="pk">Website</span>
        <span class="pv"><input class="tag-input" style={{ width: "100%" }} placeholder="https://" value={p.value.url} onInput={(e) => set("url", e.currentTarget.value)} />
          <Show when={link()}><button class="icon-btn" title="Open" onClick={() => api.open(link())}><ExternalLink size={14} /></button></Show></span></div>
      <div class="lf-row"><span class="pk">Username</span>
        <span class="pv"><input class="tag-input" style={{ width: "100%" }} autocomplete="off" value={p.value.username} onInput={(e) => set("username", e.currentTarget.value)} />
          <Show when={p.value.username}><button class="icon-btn" title="Copy username" onClick={() => copySecret(p.value.username, "Username")}><Copy size={14} /></button></Show></span></div>
      <div class="lf-row"><span class="pk">Password</span>
        <span class="pv"><input class="tag-input lf-pw" style={{ width: "100%" }} type={show() ? "text" : "password"} autocomplete="new-password" value={p.value.password} onInput={(e) => set("password", e.currentTarget.value)} />
          <button class="icon-btn" title={show() ? "Hide" : "Show"} onClick={() => setShow(!show())}>{show() ? <EyeOff size={14} /> : <Eye size={14} />}</button>
          <button class="icon-btn" title="Generate a password" onClick={() => setGen(true)}><KeyRound size={14} /></button>
          <Show when={p.value.password}><button class="icon-btn" title="Copy password" onClick={() => copySecret(p.value.password, "Password")}><Copy size={14} /></button></Show></span></div>
      <div class="lf-row"><span class="pk">One-time code</span>
        <span class="pv lf-col"><input class="tag-input" style={{ width: "100%" }} autocomplete="off" placeholder="Secret key, or paste the otpauth:// link" value={p.value.totp} onInput={(e) => set("totp", e.currentTarget.value)} />
          <TotpRow secret={p.value.totp} /></span></div>
      <Show when={gen()}><GeneratorDialog onUse={(pw) => { set("password", pw); setShow(true); }} onClose={() => setGen(false)} /></Show>
    </div>
  );
}
