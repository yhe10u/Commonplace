// Calendar settings: your own calendars, subscribed iCal feeds, and the Google Calendar section.
import { createSignal, For, Show } from "solid-js";
import { api, type CalConfig } from "../../lib/api";
import { bump, fail, toast } from "../../lib/store";
import { Modal } from "../../components/ui";
import { ask, askText } from "../../components/Dialog";
import { G } from "../../components/Icon";
import { GoogleSection } from "./GoogleSection";
import { loadPrefs, PREFS_KEY } from "./model";

// ---------- calendars & subscriptions ----------
export const COLORS = ["#7aa7e8", "#a98ae8", "#e8a25c", "#7cc79a", "#e87a8f", "#5cc8c0", "#e2b93b", "#9b9aa2"];
/** Ask for a name and add a calendar of your own (Uni, Work, Family…). Returns its name, or null. */
export async function newCalendar(): Promise<string | null> {
  const name = (await askText({ title: "New calendar", message: "A category for your events, like Family, Gym or Side project.", ok: "Add calendar", placeholder: "Calendar name" }))?.trim();
  if (!name) return null;
  try {
    const c = await api.calConfig();
    if (c.calendars.some((x) => x.name.toLowerCase() === name.toLowerCase())) { toast(`“${name}” already exists`); return name; }
    await api.calConfigSave({ ...c, calendars: [...c.calendars, { name, color: COLORS[c.calendars.length % COLORS.length] }] });
    bump();
    toast(`Added “${name}”`);
    return name;
  } catch (e) { fail(e); return null; }
}

export function CalendarSettings(p: { onClose: () => void }) {
  const [cfg, setCfg] = createSignal<CalConfig | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [nu, setNu] = createSignal({ name: "", url: "" });
  api.calConfig().then(setCfg).catch(fail);
  const persist = async (c: CalConfig) => { try { setCfg(await api.calConfigSave(c)); } catch (e) { fail(e); } };
  const cycle = (c: string) => COLORS[(COLORS.indexOf(c) + 1) % COLORS.length];
  const sync = async (id: string) => {
    setBusy(id);
    try {
      const [r] = await api.calSync(id);
      toast(r?.ok ? `Loaded ${r.events} events` : `Couldn't load it: ${r?.error ?? "unknown error"}`, r?.ok ? "info" : "error");
      setCfg(await api.calConfig());
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const add = async () => {
    const { name, url } = nu();
    if (!/^(https?|webcal):\/\//i.test(url.trim())) return toast("Paste the calendar's address. It starts with https:// or webcal://");
    const c = cfg()!;
    const saved = await api.calConfigSave({ ...c, subscriptions: [...c.subscriptions, { id: "", name: name.trim() || "Subscribed calendar", url: url.trim(), color: COLORS[(c.subscriptions.length + 4) % COLORS.length], enabled: true, lastSync: 0, lastError: "", eventCount: 0 }] }).catch((e) => { fail(e); return null; });
    if (!saved) return;
    setCfg(saved);
    setNu({ name: "", url: "" });
    await sync(saved.subscriptions[saved.subscriptions.length - 1].id);
  };
  const ago = (t: number) => (t ? `${new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "never");
  return (
    <Modal title="Calendars" onClose={p.onClose} width={560}>
      <Show when={cfg()}>
        {(c) => (
          <>
            <GoogleSection onChange={() => api.calConfig().then(setCfg).catch(() => {})} />
            <div class="card-h" style={{ "margin-top": "20px" }}>Your calendars</div>
            <p class="faint" style={{ "font-size": "12px", "margin-bottom": "8px" }}>Events you add in Commonplace. Each event is a Markdown file in your vault's Calendar folder.</p>
            <For each={c().calendars}>
              {(cal, i) => (
                <div class="row" style={{ "margin-bottom": "6px" }}>
                  <button class="cdot big" style={{ background: cal.color }} title="Change color" onClick={() => persist({ ...c(), calendars: c().calendars.map((x, j) => (j === i() ? { ...x, color: cycle(x.color) } : x)) })} />
                  <input class="input grow" value={cal.name} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onChange={async (e) => {
                    const el = e.currentTarget, name = el.value.trim();
                    if (!name || name === cal.name) { el.value = cal.name; return; }
                    try {
                      const before = cal.name;
                      setCfg(await api.calRename(before, name)); bump();
                      // a hidden calendar stays hidden under its new name
                      const p = loadPrefs();
                      if (p.hidden.includes(`local:${before}`)) localStorage.setItem(PREFS_KEY, JSON.stringify({ ...p, hidden: p.hidden.map((h) => (h === `local:${before}` ? `local:${name}` : h)) })); toast(`Renamed to “${name}”. Its events moved with it.`); }
                    catch (err) { el.value = cal.name; fail(err); }
                  }} />
                  <Show when={c().calendars.length > 1}><button class="icon-btn" title="Remove (events keep their files)" onClick={() => persist({ ...c(), calendars: c().calendars.filter((_, j) => j !== i()) })}><G c="✕" /></button></Show>
                </div>
              )}
            </For>
            <button class="btn sm" onClick={() => persist({ ...c(), calendars: [...c().calendars, { name: `Calendar ${c().calendars.length + 1}`, color: COLORS[c().calendars.length % COLORS.length] }] })}><G c="＋" /> Calendar</button>

            <div class="card-h" style={{ "margin-top": "20px" }}>Subscribed (read-only)</div>
            <For each={c().subscriptions} fallback={<p class="faint" style={{ "font-size": "12px" }}>None yet.</p>}>
              {(s, i) => (
                <div class="sub-row">
                  <div class="row">
                    <button class="cdot big" style={{ background: s.color }} title="Change color" onClick={() => persist({ ...c(), subscriptions: c().subscriptions.map((x, j) => (j === i() ? { ...x, color: cycle(x.color) } : x)) })} />
                    <input class="input grow" value={s.name} onChange={(e) => persist({ ...c(), subscriptions: c().subscriptions.map((x, j) => (j === i() ? { ...x, name: e.currentTarget.value } : x)) })} />
                    <label class="check" style={{ margin: 0 }}><input type="checkbox" checked={s.enabled} onChange={(e) => persist({ ...c(), subscriptions: c().subscriptions.map((x, j) => (j === i() ? { ...x, enabled: e.currentTarget.checked } : x)) })} /> On</label>
                    <button class="btn sm" disabled={busy() === s.id} onClick={() => sync(s.id)}>{busy() === s.id ? "…" : "↻"}</button>
                    <button class="icon-btn" title="Remove" onClick={async () => { if (await ask({ title: `Remove “${s.name}”?`, message: "Its events disappear from Commonplace. Nothing changes in the original calendar.", ok: "Remove", danger: true })) persist({ ...c(), subscriptions: c().subscriptions.filter((_, j) => j !== i()) }); }}><G c="✕" /></button>
                  </div>
                  <small class={s.lastError ? "err" : "faint"}>{s.lastError ? `⚠ ${s.lastError}` : `${s.eventCount} events — updated ${ago(s.lastSync)}`}</small>
                </div>
              )}
            </For>
            <div class="sub-add">
              <input class="input" placeholder="Name, e.g. Google — Personal" value={nu().name} onInput={(e) => setNu({ ...nu(), name: e.currentTarget.value })} />
              <input class="input" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" value={nu().url} onInput={(e) => setNu({ ...nu(), url: e.currentTarget.value })} onKeyDown={(e) => e.key === "Enter" && add()} />
              <button class="btn pri" disabled={!!busy()} onClick={add}>Subscribe</button>
            </div>
            <details class="help">
              <summary>How to subscribe to a calendar (read-only)</summary>
              <ol>
                <li>Open Google Calendar on the web and go to <b>Settings</b> (⚙ → Settings).</li>
                <li>Under <b>Settings for my calendars</b>, pick the calendar.</li>
                <li>Scroll to <b>Integrate calendar</b> and copy the <b>Secret address in iCal format</b>.</li>
                <li>Paste it above. Commonplace refreshes it when the calendar opens (at most hourly) or when you press ↻.</li>
              </ol>
              <p>Keep that address private: anyone with it can read the calendar. Commonplace stores it only in your vault's <code>.commonplace/calendars.json</code>. Outlook ("Publish calendar → ICS"), iCloud ("Public calendar") and most university timetables work the same way.</p>
            </details>
          </>
        )}
      </Show>
    </Modal>
  );
}

