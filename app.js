// Page behaviour: scroll drives the pages (pages.js), headlines draw themselves,
// and the template bench rearranges real records. Motion here is anime.js.
// The About page uses the same file with fewer sections and no bench.
(() => {
  const root = document.documentElement;
  if (!root.classList.contains("js")) return;                     // something failed to load: leave the plain page alone
  const { animate, createAnimatable, createDrawable, createLayout, createTimer, onScroll, splitText, stagger } = window.anime;
  const om = window.OpenMograph, pages = window.CP_PAGES, { K, reduce, clock } = pages;
  const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];

  // ---------- real screens ----------
  // A clip is fetched when its section is near and plays while its print is on the table.
  // The still under it is the clip's last frame: it is all there is without motion, or if the clip can't play.
  const plain = reduce || navigator.connection?.saveData || !CSS.supports("height", "1svh"), narrow = matchMedia("(max-width: 899px) and (min-height: 561px), (max-width: 899px) and (orientation: portrait)");
  function shotOf(el) {
    if (!el) return null;
    const box = $(".screen", el), s = { el, on: false }; let v = null, again = 0, size = "";
    s.near = () => {
      const want = narrow.matches ? "-phone" : ""; if (plain || (v && size === want)) return;
      v?.remove(); size = want; const n = v = document.createElement("video");
      n.muted = true; n.playsInline = true; n.preload = "auto"; n.setAttribute("aria-hidden", "true"); n.tabIndex = -1; n.disablePictureInPicture = true;
      n.addEventListener("playing", () => n.classList.add("going"));
      n.addEventListener("ended", () => { again = setTimeout(() => s.on && n === v && n.play().catch(() => {}), 3200); }); // rest on the result, then once more
      n.src = `assets/screens/${el.dataset.clip}${want}.mp4`; box.append(n); if (s.on) n.play().catch(() => {});
    };
    s.show = (on) => {
      if (s.on === on) return; s.on = on; el.classList.toggle("on", on); pages.touch(); clearTimeout(again); if (on) s.near(); if (!v) return;
      if (on) { v.currentTime = 0; v.play().catch(() => {}); } else v.pause();
    };
    return s;
  }

  // ---------- scroll position -> arrangement ----------
  // Each section holds its arrangement while its text is pinned; the change
  // happens in the gap between one section and the next.
  const stops = $$("[data-stop]").map((el) => ({ el, k: K[el.dataset.stop], copy: $(".copy, .hero-copy, .download-in", el), from: 0, to: 0, shot: shotOf($(".shot", el)) }));
  const make = $("#make"), main = $("main"), story = { p: 0 };
  const nav = $(".nav"), links = $$(".nav nav a[href^='#']:not(.btn)");
  let V = innerHeight;
  function measure() {
    V = innerHeight;
    const doc = document.documentElement.scrollHeight;
    stops.forEach((s, i) => {
      const r = s.el.getBoundingClientRect(), top = r.top + scrollY;
      s.from = i === 0 ? 0 : top - V * 0.12;
      s.to = s.el.matches(".hero") ? V * 0.12 : top + r.height - V * 0.92;
      if (s.k === K.files && make) s.from = top - V * 0.9;     // already in place when the daylight section lifts
      if (s.k === K.mark) { s.from = Math.min(top + r.height * 0.1, doc - V - 4); s.to = Infinity; }
      s.to = Math.max(s.to, s.from + 1);
      s.free = s.el.matches(".step:not(.yours)") && innerWidth < 900 && V > innerWidth ? top + r.height - V : Infinity; // upright phone: past here the text slides up over its figure
    });
  }
  function target(y) {
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i], n = stops[i + 1];
      if (y <= s.to || !n) return s.k;
      if (y < n.from) return s.k + ((n.k - s.k) * (y - s.to)) / (n.from - s.to);
    }
    return 0;
  }
  const smooth = createAnimatable(story, { p: { duration: 420, ease: "out(3)" } });
  let covered = false, goal = 0, moved = false;
  function onMove(e) {
    const r = make?.getBoundingClientRect(), y = scrollY;
    covered = !!r && r.top <= 0 && r.bottom >= V;
    goal = target(y);
    // before the visitor has touched anything, a scroll is the browser restoring the page: go straight there
    smooth.p(goal, reduce || !moved ? 0 : 420);
    const day = !!r && r.top <= 37 && r.bottom > 37;
    nav.classList.toggle("day", day); nav.classList.toggle("solid", y > 24); if (make) nav.classList.toggle("past", y > V * 0.6);
    for (const a of links) {
      const el = $(a.hash), b = el.getBoundingClientRect(), last = a.hash === "#journal" ? $("#home").getBoundingClientRect().bottom : b.bottom;
      if (b.top < V * 0.5 && last > V * 0.5) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
    }
  }
  for (const t of ["wheel", "touchstart", "keydown", "pointerdown"]) addEventListener(t, () => (moved = true), { passive: true, capture: true });
  addEventListener("scroll", onMove, { passive: true });
  let lastW = innerWidth, stale = false;                         // sizes are re-read once per frame at most
  addEventListener("resize", () => { if (innerWidth === lastW && matchMedia("(pointer: coarse)").matches) return; lastW = innerWidth; stale = "all"; });
  let tall = 0;
  new ResizeObserver(() => { const h = main.offsetHeight; if (h !== tall) { tall = h; stale ||= "stops"; } }).observe(main);
  const refresh = () => { if (stale === "all") pages.resize(); measure(); onMove(); stale = false; };
  addEventListener("load", () => { stale = "all"; }); addEventListener("pageshow", (e) => { if (e.persisted) stale = "all"; });
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", () => location.reload());
  measure(); onMove();

  // tabbing to something in a section brings its pages along
  main.addEventListener("focusin", (e) => { const s = stops.find((x) => x.copy.contains(e.target)); if (s && s.a < 0.6 && e.target.matches(":focus-visible")) scrollTo(0, s.k === K.mark ? 1e7 : s.el.matches(".hero") ? 0 : s.from + V * 0.12); });

  // ---------- the frame loop ----------
  let broken = false;
  createTimer({ onUpdate: () => {
    if (!root.classList.contains("js")) { if (!broken) { broken = true; stops.forEach((s) => s.copy.removeAttribute("style")); } return; }
    if (stale) refresh();
    const p = story.p, still = Math.abs(goal - p) < 0.05;
    for (const s of stops) { // text belongs to its arrangement and comes and goes with it
      const near = reduce ? 1 : om.clamp01(1.6 - Math.abs(p - s.k) * 3.2), a = Math.ceil(near * 5) / 5 * om.clamp01(1 - (scrollY - s.free) / (V * 0.06)); // held in five poses, like everything else
      if (s.a !== a) {
        const up = s.el.matches(".yours") ? 0 : 1 - Math.ceil(near * 5) / 5; // picked up off the table, or laid down on it
        s.a = a; s.copy.style.opacity = om.clamp01(a * 1.7); s.copy.style.transform = up ? `translateY(${-26 * up}px) rotate(${(-2.2 * up).toFixed(2)}deg)` : ""; s.copy.style.pointerEvents = a < 0.05 ? "none" : ""; s.copy.classList.toggle("on", a > 0.9 && !reduce);
      }
      if (s.shot) { // first the paper, then the app itself; the print is lifted off before the pages leave
        const y = scrollY, end = Math.min(s.to, s.free) - V * 0.03; if (y > s.from - V * 1.6 && y < s.to) s.shot.near();
        s.shot.show(Math.abs(p - s.k) < 0.12 && y > s.from + (end - s.from) * 0.34 && y < end);
      }
      if (a > 0.4 && s.draw) { s.draw.forEach((d) => d.play()); s.draw = null; }
    }
    if (still && Math.abs(p - K.journal) < 0.12) once("typed", 5200, "linear");
    if (still && Math.abs(p - K.notes) < 0.12) once("trail", 2600, "inOut(2)");
    if (!covered && !broken) try { pages.frame(p, performance.now()); } catch (err) { broken = true; console.error(err); } // the words must survive a drawing error
  } });
  const begun = {};
  function once(key, duration, ease) {
    if (begun[key]) return; begun[key] = true;
    if (reduce) { clock[key] = 1; pages.touch(); return; }
    animate(clock, { [key]: [0, 1], duration, ease, delay: 250, onComplete: () => pages.touch() });
  }

  // ---------- pointer on the year wheel ----------
  if (matchMedia("(hover: hover)").matches) {
    addEventListener("pointermove", (e) => {
      pages.pointer.x = e.clientX; pages.pointer.y = e.clientY;
      pages.pointer.on = "wheel" in K && story.p < 0.2 && e.clientX > innerWidth * 0.47;
    }, { passive: true });
    document.documentElement.addEventListener("pointerleave", () => (pages.pointer.on = false));
  }

  // ---------- headlines draw themselves, stroke by stroke ----------
  if (!reduce) {
    $$("[data-letter]").forEach((h) => {
      const paths = $$("path", h); if (!paths.length) return;
      const first = h.tagName === "H1", stop = stops.find((x) => x.copy.contains(h));
      const draw = animate(createDrawable(paths), { draw: ["0 0", "0 1"], duration: first ? 1100 : 800, delay: stagger(first ? 34 : 22, { start: first ? 150 : 0 }), ease: "inOut(3)", autoplay: false });
      if (stop) (stop.draw ??= []).push(draw); // starts when its text comes into view, see the frame loop
      else new IntersectionObserver((es, io) => { if (es.some((x) => x.isIntersecting)) { draw.play(); io.disconnect(); } }, { threshold: 0.4 }).observe(h);
    });
    if ($(".hero")) animate(".hero .lede, .hero .ctas, .hero .fine", { opacity: [0, 1], y: [14, 0], duration: 900, delay: stagger(110, { start: 700 }), ease: "out(4)" });
    // the story reads itself in as you scroll past it
    if ($("#story")) {
      const { words } = splitText("#story", { words: true });
      animate(words, { opacity: [0.35, 1], duration: 300, delay: stagger(60), ease: "linear", autoplay: onScroll({ target: "#book", enter: "bottom 20%", leave: "top top", sync: 0.6 }) });
    }
  }

  // ---------- the template bench ----------
  window.CP_READY = true;
  if (!make) return;
  const C = { g: "#3f9e66", b: "#3f74c4", v: "#7a5cc4", p: "#c0569a", t: "#178a88", a: "#b9742c" };
  // records: [name, stage, detail, amount, cover colour, frontmatter, notes]
  const T = [
    { name: "Reading list", folder: "Books", stages: { "Want to read": C.b, Reading: C.a, Finished: C.g }, sum: "6 books, 2,937 pages", by: "status", dates: ["started", "finished"], measure: "pages", rows: [
      ["Dune", "Finished", "Frank Herbert", "688 pages", "#c98d4f", { status: "Finished", author: "Frank Herbert", pages: 688, rating: 5, started: "2026-12-02", finished: "2026-12-14" }, "Better the second time.\n\nLinks to [[Attention is a muscle]]."],
      ["Piranesi", "Reading", "Susanna Clarke", "272 pages", "#5c8fae", { status: "Reading", author: "Susanna Clarke", pages: 272, started: "2026-12-08" }, "Page 140. The tides chapter."],
      ["The Overstory", "Want to read", "Richard Powers", "502 pages", "#5d8a5f", { status: "Want to read", author: "Richard Powers", pages: 502 }, "Ana's recommendation."],
      ["Stoner", "Finished", "John Williams", "288 pages", "#a7695d", { status: "Finished", author: "John Williams", pages: 288, rating: 5, started: "2026-11-19", finished: "2026-11-28" }, "Quiet, and it stays with you."],
      ["Klara and the Sun", "Reading", "Kazuo Ishiguro", "307 pages", "#d9a25f", { status: "Reading", author: "Kazuo Ishiguro", pages: 307, started: "2026-12-15" }, "Compare with [[Boredom and ideas]]."],
      ["Middlemarch", "Want to read", "George Eliot", "880 pages", "#7d6a94", { status: "Want to read", author: "George Eliot", pages: 880 }, "Save for the long break."]] },
    { name: "Budget", folder: "Budget", stages: { Income: C.g, Expense: C.p, Savings: C.b }, sum: "6 items, ₱25,430 left", by: "type", dates: ["date"], measure: "amount", unit: "₱", rows: [
      ["Salary", "Income", "December 1", "₱42,000", "#6fae86", { type: "Income", category: "Work", date: "2026-12-01", amount: 42000 }, "Paid on time."],
      ["Rent", "Expense", "December 2", "₱15,000", "#c77ba6", { type: "Expense", category: "Home", date: "2026-12-02", amount: 15000 }, "Contract ends in May."],
      ["Groceries", "Expense", "December 6", "₱4,280", "#d9a25f", { type: "Expense", category: "Food", date: "2026-12-06", amount: 4280 }, "Includes the Sunday dinner."],
      ["Freelance", "Income", "December 12", "₱8,500", "#5fa3a0", { type: "Income", category: "Side work", date: "2026-12-12", amount: 8500 }, "For [[Jon Park]]."],
      ["Internet", "Expense", "December 14", "₱1,790", "#8f83bd", { type: "Expense", category: "Home", date: "2026-12-14", amount: 1790 }, "Ask about the student plan."],
      ["Siargao fund", "Savings", "December 15", "₱4,000", "#6d93c4", { type: "Savings", category: "Travel", date: "2026-12-15", amount: 4000 }, "Toward [[Siargao]]."]] },
    { name: "Workouts", folder: "Workouts", stages: { Cardio: C.t, Strength: C.v, Mobility: C.g }, sum: "6 sessions, 218 minutes", by: "kind", dates: ["date"], measure: "minutes", rows: [
      ["Morning run", "Cardio", "December 14", "32 min", "#5fa9a6", { kind: "Cardio", date: "2026-12-14", minutes: 32 }, "Easy pace along the river."],
      ["Push day", "Strength", "December 15", "48 min", "#8f83bd", { kind: "Strength", date: "2026-12-15", minutes: 48 }, "Bench felt lighter."],
      ["Yoga flow", "Mobility", "December 16", "25 min", "#7fb08c", { kind: "Mobility", date: "2026-12-16", minutes: 25 }, "Hips are still tight."],
      ["Intervals", "Cardio", "December 17", "28 min", "#4f8f9c", { kind: "Cardio", date: "2026-12-17", minutes: 28 }, "Six rounds."],
      ["Pull day", "Strength", "December 12", "50 min", "#7a6fae", { kind: "Strength", date: "2026-12-12", minutes: 50 }, "First full pull-up."],
      ["Long walk", "Mobility", "December 13", "35 min", "#9bb07f", { kind: "Mobility", date: "2026-12-13", minutes: 35 }, "See [[Walking without a plan]]."]] },
    { name: "People", folder: "People", stages: { Lead: C.a, Client: C.g, Friend: C.v }, sum: "5 people", by: "stage", dates: ["last_contact"], rows: [
      ["Ana Reyes", "Friend", "Talked December 10", "Lend her Dune", "#c77ba6", { stage: "Friend", last_contact: "2026-12-10", next_step: "Lend her Dune" }, "Recommended [[The Overstory]]."],
      ["Jon Park", "Client", "Talked December 15", "Send invoice", "#6fae86", { stage: "Client", last_contact: "2026-12-15", next_step: "Send invoice" }, "Prefers email in the morning."],
      ["Mia Santos", "Lead", "Talked December 3", "Follow up", "#d9a25f", { stage: "Lead", last_contact: "2026-12-03", next_step: "Follow up" }, "Back from leave in January."],
      ["Leo Cruz", "Friend", "Talked December 16", "Get coffee", "#8f83bd", { stage: "Friend", last_contact: "2026-12-16", next_step: "Get coffee" }, "Moving to a new flat."],
      ["Rin Tan", "Lead", "Talked December 11", "Send proposal", "#5c8fae", { stage: "Lead", last_contact: "2026-12-11", next_step: "Send proposal" }, "Met at the design talk."]] },
    { name: "Recipes", folder: "Recipes", stages: { "Want to try": C.b, "Made it": C.t, Favorite: C.p }, sum: "6 recipes", by: "status", dates: ["last_made"], rows: [
      ["Chicken adobo", "Favorite", "Filipino", "50 min", "#8a5a3c", { status: "Favorite", cuisine: "Filipino", minutes: 50, rating: 5, last_made: "2026-12-13" }, "Less soy, more vinegar next time."],
      ["Miso soup", "Made it", "Japanese", "15 min", "#d0a765", { status: "Made it", cuisine: "Japanese", minutes: 15, rating: 4, last_made: "2026-12-09" }, "Add the miso off the heat."],
      ["Banana bread", "Favorite", "Baking", "70 min", "#c98d4f", { status: "Favorite", cuisine: "Baking", minutes: 70, rating: 5, last_made: "2026-12-05" }, "Use the very ripe ones."],
      ["Pesto pasta", "Made it", "Italian", "20 min", "#7f9f56", { status: "Made it", cuisine: "Italian", minutes: 20, rating: 4, last_made: "2026-12-16" }, "Cashews work fine."],
      ["Laksa", "Want to try", "Malaysian", "60 min", "#cf7a4a", { status: "Want to try", cuisine: "Malaysian", minutes: 60 }, "Find good noodles first."],
      ["Focaccia", "Want to try", "Baking", "180 min", "#b9a06a", { status: "Want to try", cuisine: "Baking", minutes: 180 }, "Start it the night before."]] },
    { name: "Travel", folder: "Trips", stages: { Planning: C.b, Booked: C.g, Done: C.v }, sum: "4 trips, ₱132,500", by: "status", dates: ["start", "end"], measure: "budget", unit: "₱", rows: [
      ["Siargao", "Booked", "January 8 to 13", "₱24,000", "#4fa6ab", { status: "Booked", start: "2027-01-08", end: "2027-01-13", budget: 24000 }, "Surf lesson on day two."],
      ["Kyoto", "Planning", "February 19 to 27", "₱85,000", "#c77b8f", { status: "Planning", start: "2027-02-19", end: "2027-02-27", budget: 85000 }, "Check the plum blossom forecast."],
      ["Baguio", "Done", "December 5 to 7", "₱9,500", "#6f9a78", { status: "Done", start: "2026-12-05", end: "2026-12-07", budget: 9500 }, "Cold, and worth it. [[Burnout, again]]"],
      ["Vigan", "Done", "November 6 to 9", "₱14,000", "#b98a5a", { status: "Done", start: "2026-11-06", end: "2026-11-09", budget: 14000 }, "Walk the old street before eight."]] },
    { name: "Courses", folder: "Courses", stages: { "Next term": C.b, "This term": C.a, Done: C.g }, sum: "5 courses", by: "status", dates: ["due"], rows: [
      ["Computer networks", "This term", "Lab write-up", "Due Dec 18", "#5c8fae", { status: "This term", progress: 72, next: "Lab write-up", due: "2026-12-18" }, "See [[Routing notes]]."],
      ["Data structures", "This term", "Problem set 6", "Due Dec 21", "#8f83bd", { status: "This term", progress: 55, next: "Problem set 6", due: "2026-12-21" }, "Trees, then graphs."],
      ["Ethics", "This term", "Essay", "Due Jan 5", "#c77ba6", { status: "This term", progress: 90, next: "Essay", due: "2027-01-05" }, "Argue the other side first."],
      ["Statistics", "Next term", "Enroll", "Jan 11", "#5fa3a0", { status: "Next term", progress: 0, next: "Enroll" }, "Ask for the morning slot."],
      ["Calculus", "Done", "Passed", "Last term", "#6fae86", { status: "Done", progress: 100 }, "Never again."]] },
  ];

  const list = $("#records"), ruled = $("#ruled"), views = $$("#views button"), tabs = $("#templates");
  let cur = 0, view = "table", layout = null, enter = null;
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

  // ---------- calendar, timeline and chart: where each record sits ----------
  const DAY = 864e5, TODAY = "2026-12-17", MONTHS = "January February March April May June July August September October November December".split(" ");
  const at0 = (d) => Date.parse(d + "T00:00Z"), iso = (ms) => new Date(ms).toISOString().slice(0, 10), word = (k) => k[0].toUpperCase() + k.slice(1).replace("_", " ");
  let month = TODAY.slice(0, 7);
  const undated = (t) => { const n = t.rows.filter((r) => !r[5][t.dates[0]]).length; return n ? `<span>${n} without a date</span>` : ""; };
  function monthGrid(t) {
    const first = at0(month + "-01"), from = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY, [y, m] = month.split("-").map(Number);
    const weeks = Math.ceil(((first - from) / DAY + new Date(Date.UTC(y, m, 0)).getUTCDate()) / 7);
    ruled.style.setProperty("--weeks", weeks);
    $(".cal-title").textContent = `${MONTHS[m - 1]} ${y}`;
    $(".cal-days").innerHTML = Array.from({ length: weeks * 7 }, (_, i) => { const d = iso(from + i * DAY); return `<i class="${d.slice(0, 7) === month ? "" : "out"}${d === TODAY ? " now" : ""}"><span>${+d.slice(8)}</span></i>`; }).join("");
    $$(".rec", list).forEach((r) => { // like the app, a record sits on its first date
      const d = t.rows[+r.dataset.i][5][t.dates[0]], n = d ? (at0(d) - from) / DAY : -1, on = n >= 0 && n < weeks * 7;
      r.classList.toggle("away", !on); if (on) { r.style.setProperty("--dc", (n % 7) + 1); r.style.setProperty("--dr", Math.floor(n / 7) + 3); }
    });
  }
  function scaffold(t) {
    const [s, e] = t.dates, dated = t.rows.filter((r) => r[5][s]), all = dated.flatMap((r) => [r[5][s], r[5][e] ?? r[5][s]]).concat(TODAY).map(at0);
    const from = Math.min(...all) - 3 * DAY, days = Math.max((Math.max(...all) - from) / DAY + 10, 28), pct = (d) => ((at0(d) - from) / DAY / days) * 100, ticks = [];
    for (let i = 0; i < days * 0.9; i++) { const d = iso(from + i * DAY), m = MONTHS[+d.slice(5, 7) - 1].slice(0, 3); if (days < 50 ? i % 7 === 0 : d.endsWith("-01") || (!i && +d.slice(8) <= 20)) ticks.push([(i / days) * 100, days < 50 ? `${m} ${+d.slice(8)}` : m]); }
    const groups = Object.keys(t.stages), val = (r) => (t.measure ? r[5][t.measure] : 1), sums = groups.map((g) => t.rows.filter((r) => r[1] === g).reduce((n, r) => n + val(r), 0)), top = Math.max(...sums), run = groups.map(() => 0);
    const place = t.rows.map((r) => {
      const k = groups.indexOf(r[1]), w = (val(r) / top) * 100, x = run[k], v = { "--hr": k + 2, "--hx": x, "--hw": w }; run[k] += w;
      if (r[5][s]) Object.assign(v, { "--tr": dated.indexOf(r) + 2, "--tx": pct(r[5][s]), "--tw": ((at0(r[5][e] ?? r[5][s]) - at0(r[5][s])) / DAY + 1) / days * 100 });
      return Object.entries(v).map(([a, b]) => `${a}:${+b.toFixed(3)}`).join(";");
    });
    return { place, html: `<div class="scaf cal"><p class="scaf-head"><b class="cal-title"></b><em>${word(s)}</em>${undated(t)}<button type="button" data-go="-1" aria-label="Previous month">‹</button><button type="button" data-go="0">Today</button><button type="button" data-go="1" aria-label="Next month">›</button></p>`
      + `<div class="cal-names" aria-hidden="true">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<span>${d}</span>`).join("")}</div><div class="cal-days" aria-hidden="true"></div></div>`
      + `<div class="scaf time"><p class="scaf-head"><b>${word(s)}${e ? ` → ${word(e)}` : ""}</b>${undated(t)}</p><div class="time-track${days < 50 ? " weeks" : ""}" aria-hidden="true">${ticks.map(([x, l]) => `<span style="left:${x.toFixed(2)}%">${l}</span>`).join("")}<i style="left:${(pct(TODAY) + 50 / days).toFixed(2)}%"></i></div></div>`
      + `<div class="scaf bars"><p class="scaf-head"><b>${t.measure ? `${word(t.measure)}, by ${t.by}` : `Records by ${t.by}`}</b></p>${groups.map((g, k) => `<p class="bar" style="--hr:${k + 2}"><span>${g}</span><i></i><span>${t.unit ?? ""}${sums[k].toLocaleString("en-US")}</span></p>`).join("")}</div>` };
  }

  function showFile(i) {
    const t = T[cur], [name, , , , , front, notes] = t.rows[i];
    $$(".rec", list).forEach((r) => r.setAttribute("aria-pressed", +r.dataset.i === i));
    $("#fileName").textContent = `${t.folder}/${name}.md`;
    const body = $("#fileBody");
    body.innerHTML = `<s>---</s>\n${Object.entries(front).map(([k, v]) => `<i>${k}:</i> ${esc(v)}`).join("\n")}\n<s>---</s>\n\n${esc(notes)}`;
    if (!reduce && body.animate) body.animate({ clipPath: ["inset(0 0 100% 0)", "inset(0 0 0% 0)"] }, { duration: 420, easing: "cubic-bezier(.2,.7,.2,1)" });
  }
  function fill() {
    const t = T[cur], stages = Object.keys(t.stages), count = stages.map(() => 0), sc = scaffold(t); month = TODAY.slice(0, 7);
    list.style.setProperty("--cols", stages.length);
    $("#scaf").innerHTML = sc.html; // its own layer, so the grid is there before the records arrive
    list.innerHTML = stages.map((s, k) => `<p class="group" style="--gc:${k + 1};--gr:1;--mo:${k * 10}">${s}</p>`).join("")
      + t.rows.map(([name, stage, a, b, c, r5], i) => { const k = stages.indexOf(stage); return `<button type="button" class="rec${r5[t.dates[0]] ? "" : " undated"}" title="${name}" data-i="${i}" aria-pressed="false" style="${sc.place[i]};--c:${c};--s:${t.stages[stage]};--gc:${k + 1};--gr:${++count[k] + 1};--mo:${k * 10 + count[k]}"><span class="cv"></span><b>${name}</b> <span class="st">${stage}</span> <span class="f f1">${a}</span> <span class="f f2">${b}</span>${/^(started|last_made)$/.test(t.dates[0]) && r5[t.dates[0]] ? ` <span class="vh">${t.dates.filter((d) => r5[d]).map((d) => `${word(d)} ${MONTHS[+r5[d].slice(5, 7) - 1]} ${+r5[d].slice(8)}`).join(", ")}</span>` : ""}</button>`; }).join("");
    monthGrid(t);
    $("#summary").textContent = t.sum;
    showFile(0); shown();
  }
  function shown() { // the open file belongs to a record you can see
    if (view === "calendar" && $(".rec[aria-pressed=true].away", list)) { const r = $(".rec:not(.away)", list); if (r) showFile(+r.dataset.i); }
  }
  T.forEach((t, i) => {
    const b = document.createElement("button"); b.type = "button"; b.textContent = t.name; b.setAttribute("aria-pressed", i === 0);
    b.addEventListener("click", () => { stopTour(); pick(i); stopTour(); }); // again, for the new month title
    tabs.append(b);
  });
  function pick(i) {
      if (i === cur) return; cur = i; enter?.complete(); enter = null; layout?.revert(); layout = null; const hold = list.style.minHeight; list.removeAttribute("style"); list.style.minHeight = hold;
      $$("button", tabs).forEach((x, j) => x.setAttribute("aria-pressed", j === i));
      fill();
      if (!reduce) enter = animate($$(".rec", list), { opacity: [0, 1], y: [16, 0], duration: 480, delay: stagger(38), ease: "out(4)" });
  }
  const move = (fn) => { if (reduce) return fn(); enter?.complete(); enter = null; layout ??= createLayout(list, { duration: 620, ease: "inOut(3.2)", delay: stagger(16) }); layout.update(fn); };
  ruled.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]"); if (!b) return; stopTour();
    const go = +b.dataset.go, [y, m] = month.split("-").map(Number); month = go ? iso(Date.UTC(y, m - 1 + go, 1)).slice(0, 7) : TODAY.slice(0, 7); move(() => monthGrid(T[cur]));
  });
  list.addEventListener("click", (e) => { const r = e.target.closest(".rec"); if (r) { stopTour(); showFile(+r.dataset.i); } });
  views.forEach((b) => b.addEventListener("click", () => { stopTour(); show(b.dataset.view); }));
  function show(name) {
    if (name === view) return; view = name;
    views.forEach((x) => x.setAttribute("aria-pressed", x.dataset.view === view));
    ruled.dataset.view = view; move(() => { list.dataset.view = view; }); shown(); // one layout per set of records: it can be interrupted and redirected mid-move
  }
  fill();

  // Until someone takes over, the bench shows itself: a template, a few of its seven views, a few files, the next template.
  const bench = $(".bench"), steps = ["file", "board", "calendar", "file", "timeline", "next", "chart", "file", "gallery", "file", "list", "next", "timeline", "file", "table", "next"], VIEWS = views.map((b) => b.dataset.view);
  let at = 0, tour = !reduce, held = false, near = false, tick = 0;
  function stopTour() { if (tour) for (const el of [list, $("#fileBody")]) el.style.minHeight = ""; tour = false; clearTimeout(tick); $$("#summary, .cal-title").forEach((el) => el.setAttribute("aria-live", "polite")); }
  function step() {
    clearTimeout(tick); if (!tour) return;
    tick = setTimeout(() => {
      if (near && !held && !document.hidden) {
        const s0 = steps[at++ % steps.length], n = T[cur].rows.length, narrow = innerWidth < 900;
        const s = narrow && VIEWS.includes(s0) ? "file" : s0; // one column: a new height would move the page under the reader
        if (narrow) for (const el of [list, $("#fileBody")]) el.style.minHeight = `${Math.max(parseFloat(el.style.minHeight) || 0, el.offsetHeight)}px`;
        if (s === "file") { let i = +$(".rec[aria-pressed=true]", list).dataset.i; for (let j = 0; j < n; j++) { i = (i + (n % 2 ? 2 : 5)) % n; if ($$(".rec", list)[i].offsetParent) break; } showFile(i); } else if (s === "next") pick((cur + 1) % T.length); else show(s);
      }
      step();
    }, 2300);
  }
  if (tour) {
    $("#summary").removeAttribute("aria-live");                 // nothing is announced while it plays by itself
    new IntersectionObserver((es) => { near = es.at(-1).isIntersecting; }, { threshold: 0.45 }).observe(bench);
    bench.addEventListener("pointerenter", () => (held = true)); bench.addEventListener("pointerleave", () => (held = false));
    bench.addEventListener("focusin", stopTour);
    step();
  }
})();
