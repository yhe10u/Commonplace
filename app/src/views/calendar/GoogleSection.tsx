// Google Calendar, two ways: sign in, choose which calendars to link, and sync both directions.
import { createSignal, For, Show } from "solid-js";
import { api, type GoogleCal, type GoogleSettings, type LinkedCal } from "../../lib/api";
import { bump, fail, toast } from "../../lib/store";
import { ask } from "../../components/Dialog";

// ---------- Google Calendar (two-way) ----------
export function GoogleSection(p: { onChange: () => void }) {
  const [st, setSt] = createSignal<{ settings: GoogleSettings; connected: boolean } | null>(null);
  const [cals, setCals] = createSignal<GoogleCal[] | null>(null);
  const [cred, setCred] = createSignal({ id: "", secret: "" });
  const [busy, setBusy] = createSignal<"" | "signin" | "sync" | "load">("");
  const load = async () => {
    try {
      const s = await api.googleStatus();
      setSt(s);
      if (s.connected && !cals()) {
        setBusy("load");
        setCals(await api.googleCalendars().catch((e) => { fail(e); return []; }));
        setBusy("");
      }
    } catch (e) { fail(e); }
  };
  load();
  const linked = (id: string) => st()?.settings.calendars.find((c) => c.id === id);
  const signIn = async () => {
    const { id, secret } = cred();
    if (!id.trim() || !secret.trim()) return toast("Paste both the client ID and the client secret");
    if (!id.trim().endsWith(".apps.googleusercontent.com")) return toast("That doesn't look like a Google client ID. It ends in .apps.googleusercontent.com", "error");
    setBusy("signin");
    toast("Finish signing in in your browser…");
    try { await api.googleConnect(id, secret); setCred({ id: "", secret: "" }); setCals(null); await load(); toast("Connected to Google Calendar"); }
    catch (e) { fail(e); } finally { setBusy(""); }
  };
  const persist = async (list: LinkedCal[]) => {
    try { const s = await api.googleLink(list); setSt({ ...st()!, settings: s }); p.onChange(); } catch (e) { fail(e); }
  };
  const toggle = (g: GoogleCal, on: boolean) => {
    const cur = st()!.settings.calendars;
    if (!on) return persist(cur.filter((c) => c.id !== g.id));
    persist([...cur, { id: g.id, name: g.name, local: g.primary ? "Google" : g.name, color: g.color, timeZone: g.timeZone, readOnly: g.readOnly, lastSync: 0, lastError: "", count: 0 }]);
  };
  const rename = (id: string, local: string) => persist(st()!.settings.calendars.map((c) => (c.id === id ? { ...c, local } : c)));
  const syncNow = async () => {
    setBusy("sync");
    try {
      const r = await api.googleSync();
      toast(r.errors.length ? `Google: ${r.errors.join("; ")}` : `Synced with Google — ${r.pulled} in, ${r.pushed} out${r.removed ? `, ${r.removed} removed` : ""}`, r.errors.length ? "error" : "info");
      bump();
      setSt(await api.googleStatus());
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const disconnect = async () => {
    if (!(await ask({ title: "Sign out of Google?", message: "Syncing stops. Events already copied stay in your vault as Commonplace events; nothing changes on Google.", ok: "Sign out" }))) return;
    try { await api.googleDisconnect(); setCals(null); await load(); } catch (e) { fail(e); }
  };
  const ago = (t: number) => (t ? new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "not yet");
  return (
    <Show when={st()}>
      {(s) => (
        <div class="gsync">
          <div class="card-h">Google Calendar — two-way</div>
          <Show when={s().connected} fallback={
            <>
              <p class="faint" style={{ "font-size": "12px", "margin-bottom": "8px" }}>Events sync both ways: edit in Commonplace or in Google, on any device. They're saved as Markdown files in your vault too, so they work offline.</p>
              <div class="sub-add">
                <input class="input" placeholder="Client ID (…apps.googleusercontent.com)" value={cred().id} onInput={(e) => setCred({ ...cred(), id: e.currentTarget.value })} />
                <input class="input" type="password" placeholder="Client secret" value={cred().secret} onInput={(e) => setCred({ ...cred(), secret: e.currentTarget.value })} onKeyDown={(e) => e.key === "Enter" && signIn()} />
                <button class="btn pri" disabled={!!busy()} onClick={signIn}>{busy() === "signin" ? "Waiting for browser…" : "Sign in with Google"}</button>
              </div>
              <details class="help">
                <summary>Get a client ID (once, about 10 minutes)</summary>
                <ol>
                  <li>Open <b>console.cloud.google.com</b> and create a project, e.g. “Commonplace”.</li>
                  <li><b>APIs &amp; Services → Library</b>: find <b>Google Calendar API</b> and press <b>Enable</b>.</li>
                  <li><b>Google Auth Platform → Get started</b>: app name “Commonplace”, your email, audience <b>External</b>.</li>
                  <li><b>Audience</b>: press <b>Publish app</b>. (Left in “Testing”, Google signs Commonplace out every 7 days.)</li>
                  <li><b>Clients → Create client</b>: type <b>Desktop app</b>, name “Commonplace”. Copy the <b>Client ID</b> and <b>Client secret</b> here.</li>
                  <li>Press <b>Sign in with Google</b>. Google warns the app isn't verified (it's your own): <b>Advanced → Go to Commonplace</b>, then allow calendar access.</li>
                </ol>
                <p>The client secret and the sign-in are stored in your Mac's Keychain, not in the vault.</p>
              </details>
            </>
          }>
            <div class="row" style={{ "margin-bottom": "8px" }}>
              <span class="grow" style={{ "font-size": "13px" }}>Signed in as <b>{s().settings.account}</b></span>
              <button class="btn sm" disabled={!!busy() || !s().settings.calendars.length} onClick={syncNow}>{busy() === "sync" ? "Syncing…" : "↻ Sync now"}</button>
              <button class="btn sm ghost" onClick={disconnect}>Sign out</button>
            </div>
            <small class={s().settings.lastError ? "err" : "faint"}>{s().settings.lastError ? `⚠ ${s().settings.lastError}` : `Last sync ${ago(s().settings.lastSync)} — syncs every 10 minutes and right after you change an event`}</small>
            <div style={{ "margin-top": "10px" }}>
              <Show when={cals()} fallback={<p class="faint" style={{ "font-size": "12px" }}>{busy() === "load" ? "Loading your Google calendars…" : ""}</p>}>
                <For each={cals()!}>
                  {(g) => (
                    <div class="row" style={{ "margin-bottom": "6px" }}>
                      <label class="check" style={{ margin: 0, "min-width": "0", flex: "1" }}>
                        <input type="checkbox" checked={!!linked(g.id)} onChange={(e) => toggle(g, e.currentTarget.checked)} />
                        <span class="cdot" style={{ background: g.color }} />
                        <span style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>{g.name}{g.readOnly ? " — read-only" : ""}</span>
                      </label>
                      <Show when={linked(g.id)}>
                        {(l) => (
                          <>
                            <span class="faint" style={{ "font-size": "12px" }}>into</span>
                            <input class="input" style={{ width: "150px" }} value={l().local} title="The Commonplace calendar its events go into" onChange={(e) => rename(g.id, e.currentTarget.value)} />
                          </>
                        )}
                      </Show>
                    </div>
                  )}
                </For>
                <small class="faint">Ticked calendars sync into the Commonplace calendar named on the right. Events you add to that Commonplace calendar go to Google.</small>
              </Show>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
