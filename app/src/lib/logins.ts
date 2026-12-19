// Logins: reading and writing the login block, one-time codes, and the password generator.
// Everything here runs in the app's window; nothing is sent anywhere.

export interface LoginFields { url: string; username: string; password: string; totp: string }
export const emptyLogin = (): LoginFields => ({ url: "", username: "", password: "", totp: "" });

const BLOCK = /^```login\n([\s\S]*?)\n```[ \t]*\n?\n?/;

/** Split a login note's body into its fields and the free-form notes after them. */
export function parseLogin(body: string): { fields: LoginFields; rest: string } {
  const m = body.match(BLOCK);
  if (!m) return { fields: emptyLogin(), rest: body };
  let f: Partial<LoginFields> = {};
  try { f = JSON.parse(m[1]); } catch { /* a damaged block reads as empty */ }
  return { fields: { ...emptyLogin(), ...f }, rest: body.slice(m[0].length) };
}

export function composeLogin(fields: LoginFields, rest: string): string {
  return "```login\n" + JSON.stringify(fields) + "\n```\n\n" + rest;
}

// ---------- one-time codes (RFC 6238) ----------

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("That isn't a valid secret key (letters A–Z and digits 2–7).");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

export interface TotpSpec { secret: string; digits: number; period: number; algorithm: "SHA-1" | "SHA-256" | "SHA-512" }

/** Accepts a bare secret or an otpauth://totp/… link (what a QR code holds). */
export function parseTotp(input: string): TotpSpec | null {
  const t = input.trim();
  if (!t) return null;
  const spec: TotpSpec = { secret: t, digits: 6, period: 30, algorithm: "SHA-1" };
  if (/^otpauth:\/\//i.test(t)) {
    try {
      const u = new URL(t);
      const secret = u.searchParams.get("secret");
      if (!secret) return null;
      spec.secret = secret;
      spec.digits = Number(u.searchParams.get("digits")) || 6;
      spec.period = Number(u.searchParams.get("period")) || 30;
      const a = (u.searchParams.get("algorithm") ?? "SHA1").toUpperCase().replace("SHA", "SHA-").replace("SHA--", "SHA-");
      if (a === "SHA-256" || a === "SHA-512") spec.algorithm = a;
    } catch { return null; }
  }
  return spec;
}

/** The code for a moment in time. `atMs` defaults to now. */
export async function totpCode(spec: TotpSpec, atMs = Date.now()): Promise<string> {
  const key = base32(spec.secret);
  const counter = Math.floor(atMs / 1000 / spec.period);
  const msg = new ArrayBuffer(8);
  const view = new DataView(msg);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: spec.algorithm }, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** spec.digits).padStart(spec.digits, "0");
}

// ---------- password generator ----------

export interface GenOptions { length: number; lower: boolean; upper: boolean; digits: boolean; symbols: boolean; noAmbiguous: boolean }
export const defaultGen = (): GenOptions => ({ length: 20, lower: true, upper: true, digits: true, symbols: true, noAmbiguous: false });

const SETS = { lower: "abcdefghijklmnopqrstuvwxyz", upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", digits: "0123456789", symbols: "!@#$%^&*()-_=+[]{};:,.?/" } as const;
const AMBIGUOUS = /[O0oIl1|]/g;

/** A uniform random integer below `max` (no modulo bias). */
function randBelow(max: number): number {
  const limit = Math.floor(2 ** 32 / max) * max;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % max;
}

function pools(o: GenOptions): string[] {
  return (["lower", "upper", "digits", "symbols"] as const)
    .filter((k) => o[k])
    .map((k) => (o.noAmbiguous ? SETS[k].replace(AMBIGUOUS, "") : SETS[k]))
    .filter((p) => p.length);
}

/** Random password with at least one character from every chosen kind. */
export function generatePassword(o: GenOptions): string {
  const ps = pools(o);
  if (!ps.length) return "";
  const len = Math.max(o.length, ps.length);
  const all = ps.join("");
  const chars = ps.map((p) => p[randBelow(p.length)]);
  while (chars.length < len) chars.push(all[randBelow(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) { const j = randBelow(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join("");
}

/** Bits of randomness in a password made with these options. */
export function entropyBits(o: GenOptions): number {
  const n = pools(o).join("").length;
  return n ? Math.floor(Math.max(o.length, pools(o).length) * Math.log2(n)) : 0;
}

export const strengthWord = (bits: number) => (bits < 40 ? "Weak" : bits < 60 ? "Fair" : bits < 80 ? "Good" : bits < 110 ? "Strong" : "Excellent");
