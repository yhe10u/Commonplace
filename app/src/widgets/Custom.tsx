// Custom mini-app widgets: your own HTML/JS on Home, run in a sandboxed
// iframe. The widget can only reach Commonplace data through `commonplace.*` calls, and only
// for the areas the user granted.
//
// What stops a widget sending data out:
// - its own content security policy blocks fetches, images, scripts and forms;
// - the `frame-src 'none'` policy in index.html stops its frame from navigating to a web page;
// - neither covers WebRTC or preconnect and DNS prefetch hints, so the webview has those turned
//   off (src-tauri/src/widget_net.rs) before any widget starts. If that fails, widgets get no data.
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { iconText } from "../components/Icon";
import { api } from "../lib/api";
import { addDays, today } from "../lib/dates";
import { dataVersion, followLink, skin, themePref } from "../lib/store";
import type { WidgetProps } from "./basic";

export type Grant = "journal" | "habits" | "notes" | "collections" | "calendar";
export const GRANTS: { id: Grant; label: string; detail: string }[] = [
  { id: "journal", label: "Journal", detail: "dates, titles, mood, energy, word counts, excerpts" },
  { id: "habits", label: "Habits", detail: "habits, streaks, daily completion" },
  { id: "notes", label: "Notes", detail: "titles, types, tags, excerpts" },
  { id: "collections", label: "Collections", detail: "records and their fields" },
  { id: "calendar", label: "Calendar", detail: "events" },
];

const THEME_VARS = ["--bg", "--panel", "--card", "--card2", "--line", "--line2", "--text", "--muted", "--faint", "--accent", "--accent-soft", "--green", "--blue", "--rose", "--violet", "--teal", "--serif", "--sans", "--mono", "--data", "--pink"];
const themeVars = () => {
  const cs = getComputedStyle(document.documentElement);
  return Object.fromEntries(THEME_VARS.map((v) => [v, cs.getPropertyValue(v).trim()]));
};

const RUNTIME = `
(function(){
  var n = 0, pending = {};
  window.addEventListener('message', function(e){
    var m = e.data; if (!m || !m.cp) return;
    if (m.cp === 'reply') { var p = pending[m.id]; if (!p) return; delete pending[m.id]; m.error ? p[1](new Error(m.error)) : p[0](m.result); }
    else if (m.cp === 'theme') { for (var k in m.vars) document.documentElement.style.setProperty(k, m.vars[k]); }
    else if (m.cp === 'refresh') { window.dispatchEvent(new Event('commonplace:refresh')); }
  });
  function call(name, args){ return new Promise(function(res, rej){ var id = ++n; pending[id] = [res, rej]; parent.postMessage({ cp: 'call', id: id, name: name, args: args || {} }, '*'); }); }
  window.commonplace = {
    today: function(){ return call('today'); },
    journal: { recent: function(n){ return call('journal.recent', { n: n }); }, range: function(from, to){ return call('journal.range', { from: from, to: to }); } },
    habits: { list: function(){ return call('habits.list'); }, summary: function(){ return call('habits.summary'); }, heatmap: function(from, to, habit){ return call('habits.heatmap', { from: from, to: to, habit: habit }); } },
    notes: { list: function(type){ return call('notes.list', { type: type }); } },
    collections: function(){ return call('collections.list'); },
    collection: function(id){ return call('collection.records', { id: id }); },
    calendar: { events: function(from, to){ return call('calendar.events', { from: from, to: to }); } },
    addDays: function(date, n){ var d = new Date(date + 'T00:00'); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); },
    open: function(target){ return call('open', { target: target }); },
    onRefresh: function(fn){ window.addEventListener('commonplace:refresh', fn); }
  };
  window.addEventListener('error', function(e){ document.body.insertAdjacentHTML('beforeend', '<pre class="cp-err">' + String(e.message).replace(/</g, '&lt;') + '</pre>'); });
  window.addEventListener('unhandledrejection', function(e){ document.body.insertAdjacentHTML('beforeend', '<pre class="cp-err">' + String(e.reason && e.reason.message || e.reason).replace(/</g, '&lt;') + '</pre>'); });
})();`;

const BASE_CSS = `
html,body{margin:0;height:100%;background:transparent;color:var(--text);font:13px/1.45 var(--sans);-webkit-font-smoothing:antialiased}
body{padding:2px;box-sizing:border-box;overflow:auto}
.big{font:600 26px/1.1 var(--sans);letter-spacing:-.02em}.muted{color:var(--muted)}.faint{color:var(--faint)}
.row{display:flex;align-items:center;gap:8px}.bar{height:8px;border-radius:4px;background:var(--card2);overflow:hidden}.bar>i{display:block;height:100%;background:var(--data, var(--accent));border-radius:4px}
a{color:var(--accent);cursor:pointer}.cp-err{color:var(--rose);font:11px var(--mono);white-space:pre-wrap}`;

/** The iframe document: CSP (no fetches), theme variables, the commonplace runtime, then the widget's code. */
const scheme = () => (document.documentElement.dataset.theme === "light" ? "light" : "dark");
// the frame must use the app's color scheme, or WebKit paints it on an opaque white backdrop
const buildDoc = (code: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="color-scheme" content="${scheme()}">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:">
<style>:root{color-scheme:${scheme()};${Object.entries(themeVars()).map(([k, v]) => `${k}:${v}`).join(";")}}${BASE_CSS}</style>
<script>${RUNTIME}</script></head><body>${code}</body></html>`;

// Asked once for the page; a failure is tried again by the next widget to start.
let blocking: Promise<boolean> | undefined;
const blockNetwork = () => (blocking ??= api.widgetNetworkBlock().then(() => true, (e) => { console.error(e); blocking = undefined; return false; }));

/** Run one `commonplace.*` call for a widget, if its grants allow it. `grants` is null when the
 *  network block failed. */
async function handle(name: string, args: any, grants: Grant[] | null): Promise<any> {
  const need = (g: Grant) => { if (!grants) throw new Error("Commonplace couldn't block network access for widgets on this Mac, so they get no data."); if (!grants.includes(g)) throw new Error(`This widget isn't allowed to read ${g}. Grant it in the widget's ⚙ settings.`); };
  switch (name) {
    case "today": return today();
    case "open": followLink(String(args.target ?? "")); return true;
    case "journal.recent": need("journal"); return (await api.journalList(Math.min(Number(args.n) || 14, 365))).map(({ date, title, mood, energy, words, excerpt }) => ({ date, title, mood, energy, words, excerpt }));
    case "journal.range": need("journal"); return api.journalRange(args.from ?? addDays(today(), -29), args.to ?? today());
    case "habits.list": need("habits"); return (await api.habits()).filter((h) => !h.archived).map(({ id, name, icon, color, kind, target, unit, schedule, area }) => ({ id, name, icon: iconText(icon), color, kind, target, unit, schedule, area }));
    case "habits.summary": need("habits"); return api.habitSummary(today());
    case "habits.heatmap": need("habits"); return api.habitHeatmap(args.from ?? addDays(today(), -29), args.to ?? today(), args.habit || undefined);
    case "notes.list": need("notes"); return (await api.notes(args.type || undefined)).map(({ title, kind, tags, updated, excerpt, linksIn }) => ({ title, type: kind, tags, updated, excerpt, linksIn }));
    case "collections.list": need("collections"); return (await api.modules()).map(({ id, name, icon, fields, count }) => ({ id, name, icon: iconText(icon), count, fields: fields.map((f) => ({ key: f.key, name: f.name, type: f.type, options: f.options?.map((o) => o.value) })) }));
    case "collection.records": need("collections"); return (await api.records(String(args.id))).map(({ title, values, updated }) => ({ title, values, updated }));
    case "calendar.events": need("calendar"); return api.calEvents(args.from ?? today(), args.to ?? addDays(today(), 6));
    default: throw new Error(`Unknown call commonplace.${name}`);
  }
}

export function CustomWidget(p: WidgetProps) {
  let frame!: HTMLIFrameElement;
  const grants = () => (p.widget.config.grants ?? []) as Grant[];
  // unset until the block has been tried: the frame must not exist before then
  const [blocked, setBlocked] = createSignal<boolean>();
  onMount(() => void blockNetwork().then(setBlocked));
  const [doc, setDoc] = createSignal(buildDoc(p.widget.config.code ?? ""));
  createEffect(on(() => p.widget.config.code, (c) => setDoc(buildDoc(c ?? "")), { defer: true }));
  const onMessage = async (e: MessageEvent) => {
    if (e.source !== frame?.contentWindow || !e.data || e.data.cp !== "call") return;
    const { id, name, args } = e.data;
    try { frame.contentWindow!.postMessage({ cp: "reply", id, result: await handle(name, args, blocked() ? grants() : null) }, "*"); }
    catch (err: any) { frame.contentWindow!.postMessage({ cp: "reply", id, error: String(err?.message ?? err) }, "*"); }
  };
  onMount(() => window.addEventListener("message", onMessage));
  onCleanup(() => window.removeEventListener("message", onMessage));
  // keep the widget in step with the theme and with data changes
  createEffect(on([themePref, skin], () => setTimeout(() => setDoc(buildDoc(p.widget.config.code ?? "")), 60), { defer: true }));
  createEffect(on(dataVersion, () => frame?.contentWindow?.postMessage({ cp: "refresh" }, "*"), { defer: true }));
  return (
    <>
      <div class="w-h"><span class="t">{p.widget.config.title || "Custom widget"}</span>
        <span class="more" title={`Can read: ${grants().join(", ") || "nothing"}`}>{grants().length ? `🔒 ${grants().length} area${grants().length > 1 ? "s" : ""}` : "🔒 no data"}</span>
      </div>
      <div class="w-body" style={{ overflow: "hidden" }}>
        <Show when={(p.widget.config.code ?? "").trim()} fallback={<div class="empty">Open ⚙ to write this widget, or start from an example.</div>}>
          <Show when={blocked() !== undefined}>
            <iframe ref={frame} class="cw-frame" sandbox="allow-scripts" srcdoc={doc()} title={p.widget.config.title || "Custom widget"} style={{ "color-scheme": scheme() }} />
          </Show>
        </Show>
      </div>
    </>
  );
}

// ---------- examples ----------
export const EXAMPLES: { name: string; grants: Grant[]; code: string }[] = [
  {
    name: "Countdown",
    grants: [],
    code: `<div id="c" style="height:100%;display:flex;flex-direction:column;justify-content:center"></div>
<script>
  // change these two lines
  const target = "2027-01-15";
  const label = "until the thesis is due";
  async function draw() {
    const t = await commonplace.today();
    const days = Math.round((new Date(target) - new Date(t)) / 864e5);
    document.getElementById("c").innerHTML =
      '<div class="big">' + days + ' <span class="muted" style="font-size:14px">days</span></div><div class="muted">' + label + '</div>';
  }
  draw(); commonplace.onRefresh(draw);
</script>`,
  },
  {
    name: "Habit streaks",
    grants: ["habits"],
    code: `<div id="list"></div>
<script>
  async function draw() {
    const [habits, s] = await Promise.all([commonplace.habits.list(), commonplace.habits.summary()]);
    const best = Math.max(1, ...s.habits.map(h => h.best));
    document.getElementById("list").innerHTML = habits.map(h => {
      const st = s.habits.find(x => x.id === h.id) || { streak: 0 };
      return '<div style="margin:6px 0"><div class="row" style="justify-content:space-between"><span>' + h.icon + ' ' + h.name +
        '</span><b>🔥 ' + st.streak + '</b></div><div class="bar"><i style="width:' + (st.streak / best * 100) + '%;background:' + h.color + '"></i></div></div>';
    }).join("");
  }
  draw(); commonplace.onRefresh(draw);
</script>`,
  },
  {
    name: "Mood vs habits",
    grants: ["journal", "habits"],
    code: `<div id="out"></div>
<script>
  async function draw() {
    const t = await commonplace.today(), from = commonplace.addDays(t, -59);
    const [days, heat] = await Promise.all([commonplace.journal.range(from, t), commonplace.habits.heatmap(from, t)]);
    const done = Object.fromEntries(heat.map(h => [h.date, h.ratio]));
    const good = [], low = [];
    for (const d of days) if (d.mood) ((done[d.date] ?? 0) >= 0.7 ? good : low).push(d.mood);
    const avg = a => a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : "–";
    document.getElementById("out").innerHTML =
      '<div class="muted">Average mood, last 60 days</div>' +
      '<div class="row" style="gap:20px;margin-top:8px"><div><div class="big">' + avg(good) + '</div><div class="faint">on days with ≥70% habits (' + good.length + ')</div></div>' +
      '<div><div class="big">' + avg(low) + '</div><div class="faint">on other days (' + low.length + ')</div></div></div>';
  }
  draw(); commonplace.onRefresh(draw);
</script>`,
  },
  {
    name: "Reading pace",
    grants: ["collections"],
    code: `<div id="out"></div>
<script>
  // books finished this year vs a yearly goal (needs a Books collection with a "finished" date field)
  const goal = 20;
  async function draw() {
    const t = await commonplace.today(), year = t.slice(0, 4);
    const cols = await commonplace.collections();
    const books = cols.find(c => /book/i.test(c.name));
    if (!books) { document.getElementById("out").textContent = "No Books collection yet."; return; }
    const recs = await commonplace.collection(books.id);
    const done = recs.filter(r => String(r.values.finished || "").startsWith(year)).length;
    const dayOfYear = (new Date(t) - new Date(year + "-01-01")) / 864e5 + 1;
    const expected = Math.round(goal * dayOfYear / 365);
    document.getElementById("out").innerHTML =
      '<div class="row" style="justify-content:space-between"><div class="big">' + done + ' <span class="muted" style="font-size:14px">/ ' + goal + ' books</span></div>' +
      '<span class="' + (done >= expected ? '' : 'muted') + '">' + (done >= expected ? 'on pace ✓' : (expected - done) + ' behind pace') + '</span></div>' +
      '<div class="bar" style="margin-top:10px"><i style="width:' + Math.min(100, done / goal * 100) + '%"></i></div>';
  }
  draw(); commonplace.onRefresh(draw);
</script>`,
  },
];

/** The ⚙ settings for a custom widget: code, data access, examples. */
export function CustomSettings(p: { config: Record<string, any>; set: (k: string, v: any) => void }) {
  const grants = () => (p.config.grants ?? []) as Grant[];
  const toggle = (g: Grant) => p.set("grants", grants().includes(g) ? grants().filter((x) => x !== g) : [...grants(), g]);
  return (
    <>
      <div class="field"><span>Start from an example</span>
        <div class="row" style={{ "flex-wrap": "wrap" }}>
          <For each={EXAMPLES}>{(ex) => <button class="btn sm" onClick={() => { p.set("code", ex.code); p.set("grants", ex.grants); if (!p.config.title) p.set("title", ex.name); }}>{ex.name}</button>}</For>
        </div>
      </div>
      <label class="field"><span>HTML, CSS and JavaScript</span>
        <textarea class="notes-area cw-code" spellcheck={false} value={p.config.code ?? ""} onInput={(e) => p.set("code", e.currentTarget.value)}
          placeholder={'<div id="out"></div>\n<script>\n  commonplace.habits.summary().then(s => out.textContent = s.todayDone + " habits done");\n</script>'} />
        <small class="faint">Use <code>commonplace.today()</code>, <code>commonplace.journal.range(from, to)</code>, <code>commonplace.habits.summary()</code>, <code>commonplace.notes.list()</code>, <code>commonplace.collection(id)</code>, <code>commonplace.calendar.events(from, to)</code>, <code>commonplace.onRefresh(fn)</code>. Theme colors are CSS variables like <code>var(--accent)</code>. Claude can write these for you.</small>
      </label>
      <div class="field"><span>This widget may read</span>
        <For each={GRANTS}>
          {(g) => (
            <label class="check" style={{ margin: "2px 0" }}>
              <input type="checkbox" checked={grants().includes(g.id)} onChange={() => toggle(g.id)} />
              <b style={{ "font-weight": 500, color: "var(--text)" }}>{g.label}</b> <span class="faint">— {g.detail}</span>
            </label>
          )}
        </For>
        <small class="faint">Widgets run in a sandbox with no network access, so what a widget reads stays in Commonplace.</small>
      </div>
    </>
  );
}
