// The pages: one canvas, 371 sheets (53 weeks x 7 days), ten arrangements.
// Scrolling moves a single number, `P`, from one arrangement to the next. Once an
// arrangement settles, IDLE keeps it doing the thing it stands for (pages turn, days
// get ticked, widgets change places) and hands back to the scroll as soon as it moves.
// Camera, projection and easing come from open-mograph.
// It is made to look like paper stop-motion: a pose is held for a moment, then the next
// one is drawn, and every sheet sits a little differently each time. Towards the logo
// the poses come faster until the movement is smooth.
window.CP_PAGES = (() => {
  const om = window.OpenMograph, GRAPH = window.CP_GRAPH, PA = window.CP_PAPER;
  const N = 371, HI = 368;                       // HI: Thursday, December 17, 2026
  const START = Date.UTC(2025, 11, 14);          // page 0, a Sunday
  const S = 14;                                  // numbers per page, see put()
  // a page can ask for fewer arrangements: <body data-scenes="book mark">
  const STATES = (document.body.dataset.scenes || "wheel book journal habits notes collections calendar home files mark").split(" ");
  const K = Object.fromEntries(STATES.map((s, i) => [s, i]));
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const BG = [14, 27, 27], PAPER = [232, 243, 242], PINK = [228, 143, 193], CARD = [36, 68, 66];
  const TEAL = [50, 201, 202], GREEN = [124, 199, 154], BLUE = [122, 167, 232], VIOLET = [179, 154, 232], AMBER = [232, 162, 92];
  const SERIF = 'Georgia, "Times New Roman", serif', MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";
  const SOFT = [159, 193, 191];
  const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const mix = (a, b, t) => [om.lerp(a[0], b[0], t), om.lerp(a[1], b[1], t), om.lerp(a[2], b[2], t)];

  // the same "random" numbers on every visit
  const noise = (i, k = 0) => { const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v); };

  const dateOf = (i) => new Date(START + i * 864e5);
  const fmtDay = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const iso = (i) => dateOf(i).toISOString().slice(0, 10);
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  // ---------- canvas and layout ----------
  const canvas = document.getElementById("pages"), ctx = canvas.getContext("2d");
  let W = 0, V = 0, dpr = 1, small = false;
  const poses = STATES.map(() => new Float32Array(N * S));
  const regions = [];
  const marks = {};                              // where each arrangement wants its labels

  const px = (sel, prop) => { const el = document.querySelector(sel); return el ? parseFloat(getComputedStyle(el)[prop]) || 0 : 0; };
  function region(k) {
    const name = STATES[k], gut = px(".nav", "paddingLeft");
    if (name === "mark") { // the logo gets whatever room the closing text and footer leave under the menu
      const end = document.querySelector(".download-in"), foot = document.querySelector(".foot");
      const free = V - (end?.offsetHeight || 0) - (foot?.offsetHeight || 0) - 76, room = Math.max(1, free), bh = Math.min(room * 0.74, V * 0.31);
      return { cx: W * 0.5, cy: 76 + room / 2, bw: Math.min(bh * 1.55, W * 0.62), bh, fit: om.clamp01((free - 50) / 30) }; // no room, no logo: never behind the words
    }
    if (small) {
      if (name === "wheel") { // sits just under the opening text, however tall that is
        const R = Math.min(W, 620) * 0.56, copy = document.querySelector(".hero-copy"), end = copy.offsetTop + copy.offsetHeight; // offsets ignore the lift it may have while out of view
        return { cx: W * 0.5, cy: end + R * 1.34, bw: R * 2, bh: R * 2 };
      }
      const split = px(".step .pin", "paddingTop"), top = 78; // the figure ends where the text begins
      if (name === "files") return { cx: W * 0.5, cy: top + (split - top) / 2, bw: W - gut * 2, bh: split - top - 30, end: split - 40 };
      return { cx: W * 0.5, cy: (top + split - 28) / 2, bw: W - gut * 2, bh: split - 28 - top };
    }
    if (name === "wheel") return { cx: W - gut - Math.min(W - gut * 2, 1600) * 0.225, cy: V * 0.555, bw: W * 0.56, bh: V * 0.8 };
    const bw = Math.min((W - gut * 2) * (W < 900 ? 0.52 : 0.6), 980), mid = V < 800 ? (74 + V) / 2 : V * 0.52; // short windows: centre it under the menu
    return { cx: W - gut - bw / 2, cy: name === "files" ? V * 0.5 : mid, bw, bh: name === "files" ? V : Math.min(V * 0.72, 720) };
  }

  const put = (a, i, x, y, z, w, h, rx, ry, rz, r, c, alpha, lines) => {
    const o = i * S;
    a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = w; a[o + 4] = h; a[o + 5] = rx; a[o + 6] = ry; a[o + 7] = rz;
    a[o + 8] = r; a[o + 9] = c[0]; a[o + 10] = c[1]; a[o + 11] = c[2]; a[o + 12] = alpha; a[o + 13] = lines;
  };
  const tint = (i, c) => (i === HI ? PINK : c);

  // ---------- the ten arrangements ----------
  // wheel: a year is a circle. It turns, so it is laid out every frame.
  function layWheel(spin, lift) {
    const { bw, bh } = regions[K.wheel], R = Math.min(bw, bh) * 0.5, inner = R * 0.5, len = R * 0.42, a = poses[K.wheel];
    for (let i = 0; i < N; i++) {
      const th = ((i - HI) / N) * 360 + spin;
      const up = lift(i), rad = (th * Math.PI) / 180, rr = inner + len / 2 + up * R * 0.24;
      let rz = ((th + 180) % 360 + 360) % 360 - 180;
      const c = i === HI ? PINK : mix(PAPER, TEAL, noise(i, 3) < 0.1 ? 0.55 : 0);
      put(a, i, Math.sin(rad) * rr, -Math.cos(rad) * rr, 0, R * 0.3, len, 0, 90, rz, 3, c, 1, 1);
    }
  }

  const LAY = {
    book({ bw, bh }, a) {
      const h = Math.min(bh * 0.72, bw * 0.62), w = h * 0.76, base = new Float32Array(N); marks.book = { w, base };
      for (let i = 0; i < N; i++) {
        const t = 1 - (i / (N - 1)) * 2, deg = i === HI ? 66 : 90 + 83 * (t < 0 ? -1 : 1) * Math.max(0.46, Math.abs(t) ** 0.42), al = (deg * Math.PI) / 180; base[i] = deg;
        put(a, i, Math.cos(al) * w / 2, 0, Math.sin(al) * w / 2, w, h, 0, (-al * 180) / Math.PI, 0, 5, tint(i, PAPER), 1, 1);
      }
    },
    journal({ bw, bh }, a) {
      const h = Math.min(bh * (V < 560 ? 0.74 : small || W < 1200 ? 0.86 : 0.94), bw * 1.05, 620), w = Math.min(h * 0.78, bw); marks.journal = { w };
      for (let i = 0; i < N; i++) {
        if (i === HI) { put(a, i, 0, 0, 60, w * 0.96, h * 0.96, 0, 0, 0, 10, PINK, 1, 0); continue; }
        const d = Math.abs(HI - i) / N;
        put(a, i, (noise(i, 1) - 0.5) * w * 0.3, (noise(i, 2) - 0.5) * h * 0.12, -d * 220, w, h, 0, 0, (noise(i) - 0.5) * 22, 10, mix(PAPER, BG, Math.min(0.85, 0.3 + d * 3)), d < 0.2 ? 1 : 0, 0); // deeper sheets are fully covered
      }
    },
    habits({ bw, bh }, a) {
      const bands = small ? 3 : 2, cols = Math.ceil(53 / bands), p = Math.min(bw / cols, bh / (bands * 7 + (bands - 1) * 2.1 + 2.6), 30), gap = p * 2.1;
      const x0 = small ? -((cols - 1) * p) / 2 : bw / 2 - p * 0.4 - (cols - 1) * p, y0 = -((bands * 7 - 1) * p + (bands - 1) * gap) / 2;
      let done = 0, run = 0; marks.habits = { months: [], p, hit: new Uint8Array(N), sum: new Uint16Array(N), streak: new Uint16Array(N) };
      for (let i = 0; i < N; i++) {
        const wk = Math.floor(i / 7), b = Math.floor(wk / cols), x = x0 + (wk % cols) * p, y = y0 + (i % 7) * p + b * (7 * p + gap);
        const hit = i > HI - 28 || noise(i, 5) < 0.3 + 0.5 * (i / N), future = i > HI;
        if (hit && !future) { done++; run++; } else if (!future) run = 0;
        marks.habits.hit[i] = hit && !future; marks.habits.sum[i] = done; marks.habits.streak[i] = run;
        const c = hit ? mix(CARD, TEAL, 0.35 + noise(i, 6) * 0.65) : CARD;
        put(a, i, x, y, 0, p * 0.82, p * 0.82, 0, 0, 0, p * 0.1, tint(i, future ? mix(CARD, BG, 0.6) : c), 1, 0);
        if (dateOf(i).getUTCDate() === 1) marks.habits.months.push([MONTHS[dateOf(i).getUTCMonth()], x - p * 0.4, y - (i % 7) * p - p * 0.82]);
      }
      marks.habits.spare = Array.from({ length: 7 }, (_, d) => [x0 + (cols - 1) * p, y0 + d * p + (bands - 1) * (7 * p + gap)]);
      Object.assign(marks.habits, { done, run, x: x0 - p * 0.4, y: y0 + (bands * 7 - 1) * p + (bands - 1) * gap + p * 1.7 });
    },
    notes({ bw, bh }, a) {
      const deg = new Uint8Array(N); GRAPH.links.forEach((n) => deg[n]++);
      const k = small ? 0.62 : 1;
      for (let i = 0; i < N; i++) {
        const d = (5 + Math.sqrt(deg[i]) * 5) * k, c = [PAPER, PAPER, TEAL, BLUE, VIOLET][Math.floor(noise(i, 8) * 5)];
        put(a, i, (GRAPH.xy[i * 2] / 1000) * bw * 0.5, (GRAPH.xy[i * 2 + 1] / 1000) * bh * 0.52, 0, d, d, 0, 0, 0, d / 2, tint(i, mix(c, BG, 0.15)), 1, 0);
      }
    },
    collections({ bw, bh }, a) {
      const piles = [["People", 58, BLUE], ["Recipes", 46, AMBER], ["Trips", 23, GREEN], ["Budget entries", 63, VIOLET], ["Workouts", 97, TEAL], ["Books", 84, PAPER]];
      const cols = 3, gx = bw * 0.3, gz = gx * 0.95, w = gx * 0.62, step = Math.min(bh * 0.0036, 2.6);
      marks.collections = []; marks.tops = []; marks.lift = piles.map(() => 0); marks.rise = bh * 0.15; let i = 0;
      piles.forEach(([name, n, c], k) => {
        const x = (k % cols - 1) * gx, z = (Math.floor(k / cols) - 0.5) * gz;
        const top = i + n > HI && i <= HI ? HI : i + n - 1; marks.tops.push(top === HI ? [HI, i + n - 1, i + n - 2] : [top, top - 1, top - 2]);
        for (let l = 0; l < n; l++, i++) {
          const j = i === HI ? n - 1 : i > HI ? l - 1 : l; // the pink page goes on top of its pile
          put(a, i, x + (noise(i, 1) - 0.5) * 7, bh * 0.13 - j * step - (i === HI ? 16 : 0), z + (noise(i, 2) - 0.5) * 7, w, w * 0.74, 90, 0, (noise(i, 4) - 0.5) * 9, 4, tint(i, mix(c, BG, j === n - 1 ? 0 : 0.08 + noise(i, 9) * 0.34)), 1, 0);
        }
        marks.collections.push([name, n, x, bh * 0.13 - n * step - 10, z, i - n]);
      });
    },
    calendar({ bw, bh }, a) {
      const cols = small && bh >= 280 ? 3 : 4, rows = 12 / cols, mw = bw / cols, mh = bh / rows, p = Math.min((mw - (small ? 14 : 26)) / 7, (mh - (small ? 24 : 34)) / 6);
      marks.calendar = []; const plain = [], events = [];
      const at = (m) => [-bw / 2 + (m % cols) * mw + (mw - 7 * p) / 2 + p / 2, -bh / 2 + Math.floor(m / cols) * mh + (small ? 20 : 28) + p / 2];
      for (let m = 0; m < 12; m++) { const [x, y] = at(m); marks.calendar.push([MONTHS[m], x - p * 0.42, y - p / 2 - 9]); }
      for (let i = 0; i < N; i++) {
        // the days left over from 2025 become the last days of 2026
        const d = new Date(i < 18 ? Date.UTC(2026, 11, 20 + i) : START + i * 864e5), out = i > 11 && i < 18;
        const m = d.getUTCMonth(), first = new Date(Date.UTC(2026, m, 1)).getUTCDay(), cell = first + d.getUTCDate() - 1, [x, y] = at(m);
        const ev = noise(i, 11), c = ev < 0.07 ? VIOLET : ev < 0.15 ? TEAL : ev < 0.21 ? AMBER : cell % 7 === 0 || cell % 7 === 6 ? mix(PAPER, BG, 0.72) : mix(PAPER, BG, 0.5);
        const later = i > HI || i < 18;
        if (!later && i !== HI && cell % 7 > 0 && cell % 7 < 6) (ev < 0.21 ? events : plain).push([i, m]);
        put(a, i, out ? 0 : x + (cell % 7) * p, out ? 0 : y + Math.floor(cell / 7) * p, 0, p * 0.86, p * 0.86, 0, 0, 0, p * 0.1, tint(i, later ? mix(c, BG, 0.66) : c), out ? 0 : 1, 0);
      }
      // events that get dragged to another day, in the same month and never twice
      marks.drags = []; const used = new Set();
      for (let m = 0; m < 12; m++) { const e = events.filter((v) => v[1] === (m * 5 + 10) % 12), f = plain.filter((v) => v[1] === (m * 5 + 10) % 12); if (e.length && f.length) { const A = e[Math.floor(noise(m, 60) * e.length)][0], B = f[Math.floor(noise(m, 61) * f.length)][0]; if (!used.has(A) && !used.has(B)) { used.add(A).add(B); marks.drags.push([A, B]); } } }
    },
    home({ bw, bh }, a) {
      // four widgets made of pages: 91 bars, 64 ring ticks, 98 check-ins (14 weeks), 118 mood points
      const g = small ? 10 : 16, lw = bw * 0.6 - g / 2, rw = bw * 0.4 - g / 2, th = bh * 0.5 - g / 2, L = -bw / 2, T = -bh / 2, pad = small ? 12 : 22, head = small ? 30 : 48;
      const box = { mood: [L, T, lw, th], ring: [L + lw + g, T, rw, th], bars: [L, T + th + g, rw, th], checks: [L + rw + g, T + th + g, lw, th] };
      marks.home = [["Mood", box.mood], ["Habits, 30 days", box.ring], ["Pages read", box.bars], ["Check-ins", box.checks]];
      marks.slide = [0, 0, 0, 0]; marks.cards = {}; marks.group = { bars: [0, 91], ring: [91, 155], checks: [155, 253], mood: [253, N] }; marks.shift = { top: rw + g, topBack: -(lw + g), low: lw + g, lowBack: -(rw + g) };
      let i = 0;
      const bars = [6, 4, 9, 7, 11, 8, 10, 7, 12, 17]; // 91
      { const [x, y, w, h] = box.bars, iw = (w - pad * 2) / bars.length, ih = Math.min((h - head - pad) / 17, 11);
        bars.forEach((n, b) => { for (let j = 0; j < n; j++, i++) put(a, i, x + pad + iw * (b + 0.5), y + h - pad - ih * (j + 0.5), 0, iw * 0.72, ih * 0.7, 0, 0, 0, 1.5, b === 9 ? BLUE : mix(BLUE, BG, 0.45), 1, 0); }); }
      { const [x, y, w, h] = box.ring, r = Math.min(w - pad * 2, h - head - pad) * 0.5, cx = x + w / 2, cy = y + head + (h - head - pad) / 2;
        marks.ring = [cx, cy, r];
        for (let j = 0; j < 64; j++, i++) { const t = (j / 64) * 360, q = (t * Math.PI) / 180; put(a, i, cx + Math.sin(q) * r * 0.86, cy - Math.cos(q) * r * 0.86, 0, Math.max(2, r * 0.05), r * 0.26, 0, 0, t > 180 ? t - 360 : t, 1.5, j < 50 ? GREEN : CARD, 1, 0); } }
      { const [x, y, w, h] = box.checks, p = Math.min((w - pad * 2) / 14, (h - head - pad) / 7), ox = x + (w - p * 14) / 2, oy = y + h - pad - p * 7;
        for (let j = 0; j < 98; j++, i++) put(a, i, ox + p * (Math.floor(j / 7) + 0.5), oy + p * (j % 7 + 0.5), 0, p * 0.8, p * 0.8, 0, 0, 0, p * 0.2, noise(j, 21) < 0.68 ? mix(CARD, TEAL, 0.4 + noise(j, 22) * 0.6) : CARD, 1, 0); }
      { const [x, y, w, h] = box.mood, iw = (w - pad * 2) / 117, ih = h - head - pad;
        const vs = Array.from({ length: 118 }, (_, j) => Math.sin(j / 9) * 0.2 + Math.sin(j / 3.7) * 0.1 + (noise(j, 23) - 0.5) * 0.16 + j / 900), lo = Math.min(...vs), hi = Math.max(...vs);
        for (let j = 0; j < 118; j++, i++) { const v = 0.05 + ((vs[j] - lo) / (hi - lo)) * 0.9; put(a, i, x + pad + iw * j, y + head + ih * (1 - v), 1, i === HI ? 11 : 4.5, i === HI ? 11 : 4.5, 0, 0, 0, 6, i === HI ? PINK : mix(VIOLET, BG, 0.12), 1, 0); } }
    },
    files({ bw, bh, cy, end }, a) {
      // newest first, running off the bottom of the window like any long folder
      const cols = small ? 3 : Math.max(3, Math.min(7, Math.floor(bw / 118))), rows = Math.ceil(N / cols), p = small ? 17 : Math.max(17, V / 50), cw = bw / cols;
      marks.files = { rows, cols, seen: Math.min(rows, Math.floor(small ? bh / p - 5 : (V * 0.8) / p)) };
      for (let i = 0; i < N; i++) {
        const j = HI - i, k = Math.max(j, 0);
        put(a, i, -bw / 2 + Math.floor(k / rows) * cw + 6, -bh / 2 + (k % rows) * p + (small ? 8 : V * 0.13), 0, 9, 11.5, 0, 0, 0, 1.5, tint(i, mix(PAPER, BG, 0.4)), j < 0 ? 0 : (1 - 0.5 * (k / N)) * (small ? om.clamp01((end - (cy - bh / 2 + 8 + (k % rows) * p)) / (5 * p)) : 1), 0);
      }
    },
    mark({ bw, fit }, a) {
      // the logo's own geometry: a cradle and two interlocking rings
      const u = bw / 57, P = []; marks.mark = { u };
      const U = 104, seg = (s) => {
        if (s < 18) return [22, 38 + s, 90];
        if ((s -= 18) < 22) { const q = Math.PI - (s / 22) * (Math.PI / 2); return [36 + Math.cos(q) * 14, 56 + Math.sin(q) * 14, 90 - (s / 22) * 90]; }
        if ((s -= 22) < 24) return [36 + s, 70, 0];
        if ((s -= 24) < 22) { const q = Math.PI / 2 - (s / 22) * (Math.PI / 2); return [60 + Math.cos(q) * 14, 56 + Math.sin(q) * 14, -(s / 22) * 90]; }
        return [74, 56 - (s - 22), -90];
      };
      for (let i = 0; i < 168; i++) P.push([...seg((i / 167) * U), 5]);
      for (const [cx, n] of [[41, 101], [55, 102]]) for (let i = 0; i < n; i++) { const q = (i / n) * Math.PI * 2 - Math.PI / 2; let t = (q * 180) / Math.PI + 90; if (t > 180) t -= 360; P.push([cx + Math.cos(q) * 10, 50 + Math.sin(q) * 10, t, 3.5]); }
      P.forEach(([x, y, t, sw], i) => put(a, i, (x - 48) * u, (y - 53) * u, i === HI ? 2 : 0, i === HI ? u * 0.8 : u * 0.42, i === HI ? sw * u * 1.7 : sw * u, 0, 0, t, 0.6, tint(i, mix(PAPER, TEAL, noise(i, 31) * 0.22)), fit, 0));
    },
  };

  // Camera poses, as [pitch, yaw, roll, zoom] for each arrangement.
  const CAM = { wheel: [16, 34, -9, 1], book: [17, 0, 0, 1], journal: [0, 0, 0, 1], habits: [0, 0, 0, 1], notes: [0, 0, 0, 1], collections: [30, 31, 0, 1], calendar: [0, 0, 0, 1], home: [0, 0, 0, 1], files: [0, 0, 0, 1], mark: [0, 0, 0, 1] };
  const LOG = Math.log;
  const cam0 = CAM[STATES[0]], camBase = { rx: cam0[0], ry: cam0[1], rz: cam0[2], zoom: cam0[3], focalLength: 1500 };
  const camMoves = STATES.slice(1).map((s, k) => {
    const a = CAM[STATES[k]], b = CAM[s];
    return { s: k * 100, e: k * 100 + 100, drx: b[0] - a[0], dry: b[1] - a[1], drz: b[2] - a[2], dLogZoom: LOG(b[3] / a[3]), ez: om.AE_EASE.aeFlowSym };
  });
  // a small pull back in the middle of each change, so the swarm has room to cross
  STATES.slice(1).forEach((_, k) => {
    camMoves.push({ s: k * 100 + 5, e: k * 100 + 50, dLogZoom: -0.07, ez: om.AE_EASE.aeFlowSym }, { s: k * 100 + 50, e: k * 100 + 95, dLogZoom: 0.07, ez: om.AE_EASE.aeFlowSym });
  });

  // ---------- drawing ----------
  const cur = new Float32Array(N * S), quad = new Float32Array(N * 8), depth = new Float32Array(N), shade = new Float32Array(N), order = Array.from({ length: N }, (_, i) => i);
  const view = { width: 0, height: 0 }, pt = { x: 0, y: 0, z: 0 };
  let offX = 0, offY = 0, camState = null;
  const project = (x, y, z) => { pt.x = x; pt.y = y; pt.z = z; const q = om.projectWorldToScreen(pt, camState, view); q.x += offX; q.y += offY; return q; };
  const D = Math.PI / 180;
  let floor = 0.5;                               // how dark the shaded side of a page may get

  function blend(k, t) {
    const A = poses[k], B = poses[Math.min(k + 1, STATES.length - 1)];
    if (t <= 0.0001) { cur.set(A); return; }
    const spread = 0.42, lift = Math.min(W, 1200) * 0.16;
    for (let i = 0; i < N; i++) {
      // neighbours leave one after another, with a little scatter
      const wait = i === HI ? 0 : (0.75 * ((HI - i + N) % N) / N + 0.25 * noise(i, 40)) * spread;
      const raw = om.clamp01((t - wait) / (1 - spread)), u = om.AE_EASE.aeFlowMid(raw), o = i * S, arc = Math.sin(Math.PI * u);
      for (let j = 0; j < S; j++) cur[o + j] = A[o + j] + (B[o + j] - A[o + j]) * u;
      cur[o + 2] += arc * lift * (0.4 + noise(i, 41));
      cur[o] += arc * (noise(i, 42) - 0.5) * lift * 1.1;
      cur[o + 1] += arc * (noise(i, 43) - 0.5) * lift * 1.1;
      cur[o + 5] += arc * (noise(i, 44) - 0.5) * 70;
      const a = A[o + 12], b = B[o + 12]; // paper is never see-through: a sheet the next scene has no use for shrinks to a speck
      if (b < 0.05 && a > 0.05) { const g = 1 - 0.94 * om.clamp01((u - 0.6) / 0.36); cur[o + 3] *= g; cur[o + 4] *= g; cur[o + 12] = a * (1 - om.clamp01((u - 0.95) / 0.05)); }
      else if (b < 0.9) cur[o + 12] = om.lerp(a, b, om.clamp01((u - 0.88) / 0.12));
      else if (a < 0.9) cur[o + 12] = om.lerp(a, b, om.clamp01(u / 0.14));
    }
  }

  // How loosely each scene is laid by hand (degrees), and whether its sheets lie flat enough to throw their own shadow.
  const LOOSE = { wheel: 0.4, journal: 0.3, notes: 6, habits: 3.2, collections: 0.8, calendar: 3.4, home: 2, files: 5 }, FLAT = { wheel: 0, book: 0, journal: 0, collections: 0 };
  let calm = reduce ? 1 : 0, beat = 0, loose = 0, flat = 1, rim = 0, pile = 0; // calm: 1 when movement is smooth. beat: counts poses, so the paper trembles
  const wob = (i, k) => (calm >= 1 ? 0 : (noise(i, 60 + ((beat + k * 7) % 53)) - 0.5) * (1 - calm));

  function solve() {
    for (let i = 0; i < N; i++) {
      const o = i * S, w = cur[o + 3] / 2, h = cur[o + 4] / 2;
      const ax = cur[o + 5] * D, ay = cur[o + 6] * D, az = (cur[o + 7] + (i === HI ? 0 : (noise(i, 59) - 0.5) * 2 * loose + wob(i, 0) * (1 - rim) * Math.min(1.8, 20 / Math.max(w, h, 1)))) * D;
      const sx = Math.sin(ax), cx = Math.cos(ax), sy = Math.sin(ay), cy = Math.cos(ay), sz = Math.sin(az), cz = Math.cos(az);
      // local x and y axes after Rx, then Ry, then Rz
      const ux = cy * cz, uy = cy * sz, uz = -sy;
      const vx0 = sx * sy, vx = vx0 * cz - cx * sz, vy = vx0 * sz + cx * cz, vz = sx * cy;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      shade[i] = 0.5 + 0.5 * Math.min(1, Math.abs(nx * 0.5 - ny * 0.62 + nz * 0.78) * 1.25);
      if (i === HI) shade[i] = Math.max(shade[i], 0.94); else shade[i] = Math.max(shade[i], floor); // the pink page never falls into shadow
      let dz = 0;
      for (let c = 0; c < 4; c++) {
        const a = c === 0 || c === 3 ? -w : w, b = c < 2 ? -h : h;
        const q = project(cur[o] + ux * a + vx * b, cur[o + 1] + uy * a + vy * b, cur[o + 2] + uz * a + vz * b);
        const j = i === HI ? 0 : 0.7; quad[i * 8 + c * 2] = q.x + wob(i, 1) * j; quad[i * 8 + c * 2 + 1] = q.y + wob(i, 2) * j; dz += q.depth;
      }
      depth[i] = dz / 4;
    }
  }

  // A sheet's outline as scissors leave it: small chips have uneven corners, dots are nibbled round, large sheets waver.
  // With `out`, a rougher line a little outside it, for a torn border.
  function outline(i, x0, y0, x1, y1, x2, y2, x3, y3, ew, eh, round, out) {
    const P = new Path2D(), big = Math.max(ew, eh), X = (u, v) => (x0 * (1 - u) + x1 * u) * (1 - v) + (x3 * (1 - u) + x2 * u) * v, Y = (u, v) => (y0 * (1 - u) + y1 * u) * (1 - v) + (y3 * (1 - u) + y2 * u) * v;
    if (round > 0.36) { for (let k = 0; k < 9; k++) { const q = (k / 9) * 6.2832 + noise(i, 80), r = 0.5 * (1 + (noise(i, 81 + k) - 0.5) * 0.22), u = 0.5 + Math.cos(q) * r, v = 0.5 + Math.sin(q) * r; k ? P.lineTo(X(u, v), Y(u, v)) : P.moveTo(X(u, v), Y(u, v)); } P.closePath(); return P; }
    const n = out ? Math.round(big / 9) : big > 240 ? 10 : big > 70 ? 3 : 1, amp = out || (big > 70 ? Math.min(2.2, big * 0.006) : big * 0.05), du = amp / Math.max(ew, 2), dv = amp / Math.max(eh, 2);
    const w = (e, k) => (out ? (0.15 + noise(i * 5 + e, 100 + k)) * (0.35 + 1.9 * noise(i * 5 + e, 160 + (k >> 2))) : (noise(i * 5 + e, 100 + k) - 0.5) * 1.7);
    for (let e = 0; e < 4; e++) for (let k = 0; k < n; k++) { // corners move both ways
      const t = k / n, a = w(e, k), b = k ? 0 : w((e + 3) % 4, n), u = e === 0 ? t - b * du : e === 1 ? 1 + a * du : e === 2 ? 1 - t + b * du : -a * du, v = e === 0 ? -a * dv : e === 1 ? t - b * dv : e === 2 ? 1 + a * dv : 1 - t + b * dv;
      e || k ? P.lineTo(X(u, v), Y(u, v)) : P.moveTo(X(u, v), Y(u, v));
    }
    P.closePath(); return P;
  }
  let grain = null; PA.ready.then((ok) => { if (ok) { grain = ctx.createPattern(PA.grain, "repeat"); stamps.clear(); dirty = true; } });
  const lie = new DOMMatrix();
  const softly = (blur, x, y, a) => { ctx.shadowColor = `rgba(2,8,8,${a})`; ctx.shadowBlur = blur * dpr; ctx.shadowOffsetX = x * dpr; ctx.shadowOffsetY = y * dpr; }, plainly = () => { ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0; };
  function grained(P, x, y, z = 0.6) { if (!grain) return; lie.a = lie.d = z; lie.b = lie.c = 0; lie.e = x; lie.f = y; grain.setTransform(lie); ctx.fillStyle = grain; ctx.fill(P); }

  function sheet(i, fog) {
    const o = i * S, q = i * 8, alpha = cur[o + 12];
    if (alpha < 0.01) return;
    const x0 = quad[q], y0 = quad[q + 1], x1 = quad[q + 2], y1 = quad[q + 3], x2 = quad[q + 4], y2 = quad[q + 5], x3 = quad[q + 6], y3 = quad[q + 7];
    if (Math.max(x0, x1, x2, x3) < 0 || Math.min(x0, x1, x2, x3) > W || Math.max(y0, y1, y2, y3) < 0 || Math.min(y0, y1, y2, y3) > V) return;
    const far = fog * om.clamp01(-depth[i] / 620) * 0.62, s = shade[i] * (1 - far), g = i === HI ? 1 : 1 + (noise(i, 71) - 0.5) * 0.09; // no two sheets are cut from quite the same paper
    const tone = [(cur[o + 9] * s + BG[0] * (1 - s)) * g, (cur[o + 10] * s + BG[1] * (1 - s)) * g, (cur[o + 11] * s + BG[2] * (1 - s)) * g];
    const ew = Math.hypot(x1 - x0, y1 - y0), eh = Math.hypot(x3 - x0, y3 - y0), big = Math.max(ew, eh);
    const area = (x1 - x0) * (y3 - y0) - (y1 - y0) * (x3 - x0), open = Math.abs(area) / (ew * eh || 1);
    ctx.globalAlpha = alpha;
    if (rim > 0.3 && open < 0.05) { // seen edge-on, the year's pages still have thickness, so no gap opens between them
      const d1 = (x2 - x0) ** 2 + (y2 - y0) ** 2 > (x3 - x1) ** 2 + (y3 - y1) ** 2; ctx.beginPath(); if (d1) { ctx.moveTo(x0, y0); ctx.lineTo(x2, y2); } else { ctx.moveTo(x1, y1); ctx.lineTo(x3, y3); }
      ctx.strokeStyle = rgb(tone); ctx.lineWidth = small ? 3 : 4.5; ctx.stroke(); ctx.strokeStyle = rgb(BG, 0.35); ctx.lineWidth = 0.8; ctx.stroke(); ctx.globalAlpha = 1; return;
    }
    if (cur[o + 8] > 0.8 && open < 0.004) { ctx.globalAlpha = 1; return; } // no visible face at all
    const P = outline(i, x0, y0, x1, y1, x2, y2, x3, y3, ew, eh, cur[o + 8] / (Math.min(ew, eh) || 1), 0), near = pile > 0 && i < HI && i > HI - 9;
    const drop = i === HI && big > 60 ? 0.9 : near ? pile * 0.55 : flat; // in a pile only the top sheets throw a shadow, or they add up to black
    if (drop > 0.02 && big > 5) {
      if (big > 70 && (i === HI || near)) softly(Math.min(30, big * 0.06), Math.min(6, big * 0.014), Math.min(11, big * 0.026), 0.55 * drop);
      else { const f = 0.8 + Math.min(big, 90) * 0.055; ctx.fillStyle = "rgb(2,8,8)"; ctx.globalAlpha = alpha * drop * 0.34; ctx.translate(f * 0.6, f); ctx.fill(P); if (!small && big < 70) { ctx.globalAlpha = alpha * drop * 0.15; ctx.translate(f * 0.6, f); ctx.fill(P); ctx.translate(-f * 0.6, -f); } ctx.translate(-f * 0.6, -f); ctx.globalAlpha = alpha; }
    }
    const rip = i === HI ? om.clamp01((big - 150) / 150) * om.clamp01((open - 0.5) / 0.3) : 0; // a big pink page shows its torn, pale border
    if (rip > 0) { ctx.fillStyle = rgb(mix(tone, [255, 246, 250], 0.62)); ctx.fill(outline(i, x0, y0, x1, y1, x2, y2, x3, y3, ew, eh, 0, 3.6 * rip)); plainly(); }
    ctx.fillStyle = rgb(tone); ctx.fill(P); if (i === HI || near) plainly();
    if (grain && big > 9 && open > 0.02) { // paper grain, lying in the sheet's own plane
      const w = cur[o + 3] || 1, h = cur[o + 4] || 1, z = 0.56; lie.a = ((x1 - x0) / w) * z; lie.b = ((y1 - y0) / w) * z; lie.c = ((x3 - x0) / h) * z; lie.d = ((y3 - y0) / h) * z; lie.e = x0 - noise(i, 72) * 280; lie.f = y0 - noise(i, 73) * 280;
      grain.setTransform(lie); ctx.fillStyle = grain; ctx.fill(P);
    }
    if (big > 40) {
      if (open < 0.3) { ctx.strokeStyle = rgb(tone); ctx.lineWidth = 1.2; ctx.stroke(P); } // paper still has an edge
      ctx.strokeStyle = rgb(BG, 0.42 * om.clamp01(open / 0.4)); ctx.lineWidth = 0.8; ctx.stroke(P);
    }
    const ln = cur[o + 13] * om.clamp01((open - 0.12) / 0.3);
    if (ln > 0.03 && ew > 9 && eh > 30) { // ruled writing, following the sheet's perspective
      ctx.globalAlpha = alpha * ln * 0.36; ctx.strokeStyle = rgb(BG); ctx.lineWidth = Math.min(1.8, eh / 130); ctx.beginPath();
      for (let l = 0; l < 7; l++) {
        const v = 0.16 + l * 0.105, e = l === 0 ? 0.55 : l === 6 ? 0.48 : 0.86 - noise(i, 50 + l) * 0.12;
        const lx = x0 + (x3 - x0) * v, ly = y0 + (y3 - y0) * v, rx = x1 + (x2 - x1) * v, ry = y1 + (y2 - y1) * v;
        const p = area < 0 ? 0.87 : 0.13, m = area < 0 ? 1 - e : e;
        ctx.moveTo(lx + (rx - lx) * p, ly + (ry - ly) * p); ctx.lineTo(lx + (rx - lx) * m, ly + (ry - ly) * m);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  const text = (s, x, y, font, color, align = "left") => { ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = "alphabetic"; ctx.fillText(s, x, y); };
  // A label on a strip of paper. It is made once as a picture and the picture is moved: canvas text jitters when it moves.
  const stamps = new Map(), GAP = 6;
  function strip(s, size) {
    const key = `${s}|${size}|${dpr}`; let p = stamps.get(key); if (p) return p;
    if (stamps.size > 60) stamps.clear();
    const c = document.createElement("canvas"), t = c.getContext("2d"), font = `${size}px ${SERIF}`, k = dpr * 1.5; t.font = font;
    const pad = size * 0.62, w = t.measureText(s).width + pad * 2, h = size * 1.72; c.width = Math.ceil((w + GAP * 2) * k); c.height = Math.ceil((h + GAP * 2) * k);
    let seed = 7; for (const ch of s) seed = (seed * 31 + ch.charCodeAt(0)) | 0;
    t.scale(k, k); t.translate(GAP, GAP); const shape = PA.path(PA.edge(0, 0, w, h, 1.1, seed, 5)); t.fillStyle = rgb(PAPER); t.fill(shape);
    if (grain) { const g = t.createPattern(PA.grain, "repeat"); g.setTransform(new DOMMatrix([0.5, 0, 0, 0.5, Math.abs(seed % 90), 0])); t.fillStyle = g; t.fill(shape); }
    t.font = font; t.textBaseline = "alphabetic"; t.fillStyle = rgb(BG); t.fillText(s, pad, h / 2 + size * 0.33);
    p = { c, w, h, k, seed: Math.abs(seed % 97) }; stamps.set(key, p); return p;
  }
  // x, y: where the words start (or their middle), on their baseline. A label is laid down and lifted off, never faded.
  const tag = (s, x, y, size, a, align = "left") => {
    if (a < 0.08) return; const p = strip(s, size), up = 1 - a, wide = p.w - size * 1.24;
    ctx.save(); ctx.translate(align === "center" ? x : x + wide / 2, y - size * 0.33 - up * 22); ctx.rotate(((noise(p.seed, 3) - 0.5) * 2.6 + wob(p.seed, 3) * 0.6 + up * 6) * D); ctx.scale(1 + up * 0.07, 1 + up * 0.07);
    softly(6 + up * 14, 1.5 + up * 4, 3 + up * 8, 0.6); ctx.drawImage(p.c, -p.w / 2 - GAP, -p.h / 2 - GAP, p.c.width / p.k, p.c.height / p.k); ctx.restore();
  };

  const box = (x, y, w, h, r) => { // Safari 15 and older have no roundRect
    if (ctx.roundRect) return ctx.roundRect(x, y, w, h, r);
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  };

  // ---------- what each arrangement does by itself, T seconds after it settles ----------
  // `w` runs 1 to 0 as the scroll takes over, so nothing here ever fights the change.
  const ease = (x) => { x = om.clamp01(x); return x * x * (3 - 2 * x); };
  const bump = (x) => (x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) ** 2);
  const turnsOf = (T, period, move, count) => (q) => { // endless swaps: q-th pair is out (1) or back (0)
    const c = Math.floor(T / period), at = c % count, back = Math.floor(c / count) % 2, e = q < at ? 1 : q > at ? 0 : ease((T - c * period) / move);
    return back ? 1 - e : e;
  };
  const grow = (o, f) => { cur[o + 3] *= f; cur[o + 4] *= f; cur[o + 8] *= f; };
  const paint = (o, c, f) => { cur[o + 9] += (c[0] - cur[o + 9]) * f; cur[o + 10] += (c[1] - cur[o + 10]) * f; cur[o + 11] += (c[2] - cur[o + 11]) * f; };
  const life = new Float64Array(STATES.length);
  let year = 1;                                  // how much of the habit year is filled in, 0 to 1
  const IDLE = {
    book(w, T) { // the pink page turns over and back, and the leaves near the fold stir
      const { w: pw, base } = marks.book, u = T % 8, turn = ease((u - 1.4) / 1.7) - ease((u - 5.2) / 1.7);
      for (let i = 0; i < N; i++) {
        const d = Math.abs(i - 185); if (d > 120 && i !== HI) continue;
        const add = i === HI ? turn * 50 + Math.sin(T * 1.1) * 1.5 : (i > 185 ? 1 : -1) * 9 * Math.exp(-d / 34) * (0.5 + 0.5 * Math.sin(T * 1.5 - d * 0.12)) * (i > 185 ? 1 - turn * 0.4 : 0.6 + turn * 0.4);
        const o = i * S, al = (base[i] + add * w) * D;
        const q = base[i] * D; cur[o] += (Math.cos(al) - Math.cos(q)) * pw / 2; cur[o + 2] += (Math.sin(al) - Math.sin(q)) * pw / 2; cur[o + 6] -= add * w;
      }
    },
    journal(w, T) { // other days slide out of the pile and back in; the open page stays still to be read
      for (let k = 0; k < 2; k++) {
        const t = T + k * 2.3, c = Math.floor(t / 4.6), b = ease(bump((t % 4.6) / 4.2)) * w, side = (c + k) % 2 ? 1 : -1, o = (HI - 1 - ((c * 2 + k) % 9)) * S;
        cur[o] += side * marks.journal.w * (W < 1200 ? 0.14 : 0.3) * b; cur[o + 1] -= marks.journal.w * 0.05 * b; cur[o + 7] += side * (W < 1200 ? 5 : 9) * b; paint(o, PAPER, 0.35 * b);
      }
    },
    habits(w, T) { // the year empties, then fills in again day by day while the total counts up
      const u = T % 17, H = marks.habits, gone = ease((u - 2.6) / 0.8), head = u < 2.6 ? HI + 40 : om.clamp01((u - 3.6) / 6.4) * (HI + 30);
      year = u < 2.6 || u > 10 ? 1 : u < 3.4 ? 1 - gone : om.clamp01(head / HI);
      for (let i = 0; i < HI; i++) { if (!H.hit[i]) continue; const o = i * S, since = head - i; if (since < 0) paint(o, CARD, gone * w); else if (since < 16 && u > 2.6) { grow(o, 1 + 0.34 * bump(since / 16) * w); paint(o, PAPER, 0.5 * bump(since / 16) * w); } }
      const p = u > 9 ? bump((u - 9.35) / 0.9) : 0; grow(HI * S, 1 + 0.6 * p * w); cur[HI * S + 2] += 4 * p * w;
    },
    notes(w, T) { // the whole graph floats a little, links and all
      const m = (small ? 2.4 : 4.5) * w;
      for (let i = 0; i < N; i++) { const o = i * S; cur[o] += Math.sin(T * 0.52 + noise(i, 70) * 6.3) * m; cur[o + 1] += Math.cos(T * 0.43 + noise(i, 71) * 6.3) * m; }
      if (clock.trail >= 1) { const run = ((T * 0.42) % 1) * 1.6 - 0.2; GRAPH.trail.forEach((n, k) => grow(n * S, 1 + 0.45 * bump((run - k * 0.333 + 0.18) / 0.36) * w)); }
    },
    collections(w, T) { // one pile after another, the newest records lift up for a look
      marks.lift.fill(0);
      const go = (c, t) => { const k = [5, 1, 3, 4, 0, 2][((c % 6) + 6) % 6], b = ease(bump(t / 2.6)) * w; if (!b) return; marks.lift[k] = b * marks.rise;
        marks.tops[k].forEach((n, j) => { const o = n * S; cur[o + 1] -= b * marks.rise * (1 - j * 0.36); cur[o + 7] += b * (12 - j * 15); cur[o + 5] -= b * (7 - j * 3); }); };
      const T0 = T - 0.4; if (T0 <= 0) return; const c = Math.floor(T0 / 1.7), t = T0 - c * 1.7; go(c, t); if (c > 0) go(c - 1, t + 1.7);
    },
    calendar(w, T) { // events get dragged to other days
      const at = turnsOf(T, 1.5, 0.95, marks.drags.length);
      marks.drags.forEach(([a, b], q) => {
        const f = at(q), e = f * w, A = a * S, B = b * S, dx = poses[K.calendar][B] - poses[K.calendar][A], dy = poses[K.calendar][B + 1] - poses[K.calendar][A + 1], up = Math.sin(Math.PI * f) * w;
        cur[A] += dx * e; cur[A + 1] += dy * e - up * 7; cur[A + 2] += up * 30; grow(A, 1 + 0.34 * up); cur[B] -= dx * e; cur[B + 1] -= dy * e; grow(B, 1 - 0.3 * up);
      });
      const o = HI * S; grow(o, 1 + 0.14 * (0.5 - 0.5 * Math.cos(T * 1.9)) * w);
    },
    home(w, T) { // widgets change places, a row at a time, and their data keeps moving
      const at = turnsOf(T - 1.2 < 0 ? 0 : T - 1.2, 4.8, 1.25, 2), R = marks.shift, G = marks.group;
      const top = T < 1.2 ? 0 : at(0), low = T < 1.2 ? 0 : at(1);
      marks.slide = [R.top * top * w, R.topBack * top * w, R.low * low * w, R.lowBack * low * w];
      [["mood", 0], ["ring", 1], ["bars", 2], ["checks", 3]].forEach(([g, k]) => { for (let i = G[g][0]; i < G[g][1]; i++) cur[i * S] += marks.slide[k]; });
      const wave = (T * 46) % 190; for (let i = G.mood[0]; i < N; i++) { const b = bump((wave - (i - G.mood[0])) / 26) * w, o = i * S; if (b) { if (i !== HI) paint(o, PAPER, b * 0.8); grow(o, 1 + b * (i === HI ? 0.5 : 0.7)); } }
      const hand = (T * 26) % 110; for (let j = 0; j < 50; j++) { const b = bump((hand - j) / 12) * w; if (b) paint((G.ring[0] + j) * S, PAPER, b * 0.75); }
      const u = T % 6; for (let j = 0; j < 7; j++) { const o = (90 - j) * S, order = 6 - j, inn = u < 0.5 ? 1 - ease(u / 0.5) : ease((u - 0.8 - order * 0.22) / 0.4); if (inn < 0.12 && w > 0.5) cur[o + 12] = 0; cur[o + 1] -= (1 - inn) * 16 * w; }
      const c = Math.floor(T / 0.55); for (let n = 0; n < 3; n++) { const j = Math.floor(noise(c - n, 80) * 98), b = bump((T - (c - n) * 0.55) / 1.5) * w, o = (G.checks[0] + j) * S; grow(o, 1 + 0.22 * b); paint(o, TEAL, b); }
    },
    files(w, T) { // files change on disk, from any app, and get noticed
      const F = marks.files, c = Math.floor(T / 0.8); F.lit = {};
      for (let n = 0; n < 4; n++) { const i = HI - Math.floor(noise(c - n, 90) * F.cols) * F.rows - Math.floor(noise(c - n, 91) * F.seen), t = (T - (c - n) * 0.8) / 3; if (i < 0 || i >= HI || c - n < 0) continue; const b = ease(t * 9) * (1 - ease((t - 0.3) / 0.7)) * w; F.lit[i] = b; paint(i * S, TEAL, b); grow(i * S, 1 + 0.3 * b); }
      grow(HI * S, 1 + 0.25 * (0.5 - 0.5 * Math.cos(T * 1.9)) * w);
    },
    mark(w) { // pages run around the two rings, in opposite directions
      const u = marks.mark.u, f = ((((ringTurn + 180) % 360) + 360) % 360 - 180) * w;
      for (const [cx, from, n, dir] of [[41, 168, 101, 1], [55, 269, 102, -1]]) for (let i = 0; i < n; i++) {
        const o = (from + i) * S, q0 = (i / n) * Math.PI * 2 - Math.PI / 2, q = q0 + f * dir * D;
        cur[o] += (Math.cos(q) - Math.cos(q0)) * 10 * u; cur[o + 1] += (Math.sin(q) - Math.sin(q0)) * 10 * u; cur[o + 7] += f * dir;
      }
      const head = (life[K.mark] * 70) % 420; for (let i = 0; i < 168; i++) { const b = bump((head - i) / 34) * w; if (b) paint(i * S, TEAL, b * 0.8); }
    },
  };
  let ringTurn = 0;

  // ---------- what is written on or beside the pages ----------
  const ENTRY = "Walked for almost two hours with no plan. Felt the week finally leave my shoulders. Somewhere past the bridge I stopped trying to solve anything. Came home, made soup, and read twenty pages before the light went.";
  const clock = { typed: reduce ? 1 : 0, trail: reduce ? 1 : 0 };          // both run 0 to 1, once, when their arrangement settles
  const TITLES = { 368: "A quiet, good day", 301: "Rest is part of work", 214: "Walking without a plan", 97: "Boredom and ideas" };

  const OVER = {
    journal(a) {
      const q = HI * 8, x = quad[q], y = quad[q + 1], w = quad[q + 2] - x, h = quad[q + 7] - y, m = w * 0.1, u = w / (small ? 300 : 420), ink = rgb(BG), entry = small ? ENTRY.slice(0, ENTRY.indexOf(" Somewhere")) : ENTRY; // fewer, larger words on a phone
      ctx.globalAlpha = a;
      text("Thursday, December 17", x + m, y + m + 10 * u, `${14.5 * u}px ${SERIF}`, rgb(BG, 0.78));
      text("A quiet, good day", x + m, y + m + 52 * u, `${33 * u}px ${SERIF}`, ink);
      ctx.font = `${18.5 * u}px ${SERIF}`;
      const n = Math.round(clock.typed * entry.length), max = w - m * 2; let line = "", ly = y + m + 98 * u, count = 0, cx = x + m, cy = ly;
      const flush = (s) => { const vis = s.slice(0, Math.max(0, n - count)); ctx.fillStyle = ink; ctx.fillText(vis, x + m, ly); if (vis) { cx = x + m + ctx.measureText(vis).width; cy = ly; } count += s.length; ly += 30 * u; };
      for (const wd of entry.split(" ")) { const next = line + wd + " "; if (ctx.measureText(next).width > max && line) { flush(line); line = wd + " "; } else line = next; }
      flush(line);
      if (clock.typed < 1 || (!reduce && (life[K.journal] * 0.9) % 1 < 0.55)) { if (clock.typed >= 1) { ctx.font = `${18.5 * u}px ${SERIF}`; cx = x + m + ctx.measureText("Rest is part of work").width + 3; cy = ly + 14 * u; } ctx.fillStyle = ink; ctx.fillRect(cx + 1, cy - 16 * u, 1.6 * u, 20 * u); }
      if (clock.typed > 0.9) { ctx.globalAlpha = a * om.clamp01((clock.typed - 0.9) * 12); const s = "Rest is part of work", yy = ly + 14 * u; ctx.fillStyle = ink; ctx.fillText(s, x + m, yy); ctx.fillRect(x + m, yy + 4 * u, ctx.measureText(s).width, 1.2 * u); ctx.globalAlpha = a; }
      const by = y + h - m;
      for (let k = 0; k < 5; k++) { ctx.beginPath(); ctx.arc(x + m + 58 * u + k * 21 * u, by - 5 * u, 6.5 * u, 0, 7); ctx.lineWidth = 1.5 * u; ctx.strokeStyle = ink; ctx.stroke(); if (k < 4 && clock.typed > 0.8 + k * 0.05) { ctx.fillStyle = ink; ctx.fill(); } }
      text("Mood", x + m, by, `${14.5 * u}px ${SERIF}`, ink);
      text(small ? "#walking" : "#walking  #rest", x + w - m, by, `${14.5 * u}px ${SERIF}`, ink, "right");
      ctx.globalAlpha = 1;
    },
    habits(a) {
      const g = marks.habits, o = project(0, 0, 0), size = Math.max(11.5, Math.min(14, g.p * 0.78));
      ctx.globalAlpha = a;
      g.months.forEach(([m, x, y], i) => { if (!small || i % 2 === 0) text(m, o.x + x, o.y + y, `${size}px ${SERIF}`, rgb(SOFT)); });
      if (!document.querySelector("#habits .shot.on")) // the print of the app would cut this line in half
        text(`${small ? "" : "Read 20 minutes: "}${year < 1 ? g.sum[Math.floor(year * HI)] : g.done} days this year, ${year < 1 ? g.streak[Math.floor(year * HI)] : g.run} in a row`, o.x + g.x, o.y + g.y + (small ? Math.max(2, 20 - g.p * 1.2) - 5 : 10), `${small ? 14 : 17}px ${SERIF}`, rgb(PAPER));
      ctx.globalAlpha = 1;
    },
    collections(a) {
      if (document.querySelector("#collections .shot.on")) return; // these too
      for (const [k, [name, n, x, y, z, first]] of marks.collections.entries()) {
        const s = small ? name.split(" ")[0] : `${n} ${name.toLowerCase()}`, size = small ? 12 : 15;
        if (k < 2) { // a back pile: its label steps aside while the pile in front is raised
          const q = project(x, y - marks.lift[k], z), show = 1 - om.clamp01((marks.lift[k + 4] / marks.rise) * 2.5);
          if (show > 0.02) tag(s, q.x, Math.max(q.y - (small ? 22 : 46), 92), size, a * show, "center"); continue;
        }
        let c = 0; for (let j = 1; j < 4; j++) if (quad[first * 8 + j * 2 + 1] > quad[first * 8 + c * 2 + 1]) c = j; // under the near corner of the pile
        tag(s, quad[first * 8 + c * 2], quad[first * 8 + c * 2 + 1] + (small ? 17 : 27), size, a, k === 2 ? "left" : "center"); // trips grows away from the books beside it
      }
    },
    calendar(a) {
      const o = project(0, 0, 0); ctx.globalAlpha = a;
      for (const [m, x, y] of marks.calendar) text(m, o.x + x, o.y + y, `${small ? 12 : 15}px ${SERIF}`, rgb(m === "Dec" ? PAPER : SOFT));
      ctx.globalAlpha = 1;
    },
    home(a, only) { // `only`: one widget's label, drawn with its card
      const o = project(0, 0, 0); if (only === undefined && a > 0.999) return; ctx.globalAlpha = a;
      for (const [k, [name, [x, y]]] of marks.home.entries()) if (only === undefined || only === k) text(name, o.x + x + marks.slide[k] + (small ? 12 : 22), o.y + y + (small ? 20 : 31), `${small ? 12 : 15}px ${SERIF}`, rgb(SOFT));
      const [cx, cy, r] = marks.ring; if (only === undefined || only === 1) text("78%", o.x + cx + marks.slide[1], o.y + cy + r * 0.13, `${r * 0.38}px ${SERIF}`, rgb(PAPER), "center");
      ctx.globalAlpha = 1;
    },
    files(a) {
      const f = `${small ? 10 : 11}px ${MONO}`; ctx.globalAlpha = a; ctx.font = f; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      for (let i = 0; i <= HI; i++) { const q = i * 8, y = quad[q + 1]; if (y < -20 || y > V + 20 || cur[i * S + 12] < 0.03) continue; ctx.globalAlpha = a * cur[i * S + 12]; if (i === HI) ctx.font = `${small ? 11 : 12.5}px ${MONO}`; else if (i === HI - 1 || i === 0) ctx.font = f; const lit = marks.files.lit?.[i]; ctx.fillStyle = i === HI ? rgb(PINK) : lit ? rgb(mix(SOFT, PAPER, lit)) : rgb(SOFT); ctx.fillText(`${iso(i)}.md`, quad[q + 2] + 6, y + 9.5); }
      ctx.globalAlpha = 1;
    },
  };

  function under(name, a) { // things that sit behind the pages
    if (name === "habits") { // the last week of the wall is still to come
      const o = project(0, 0, 0), p = marks.habits.p; ctx.globalAlpha = a * 0.35; ctx.fillStyle = rgb(CARD);
      for (const [x, y] of marks.habits.spare) { ctx.beginPath(); box(o.x + x - p * 0.4, o.y + y - p * 0.4, p * 0.8, p * 0.8, p * 0.18); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
    if (name === "notes") {
      const L = GRAPH.links; ctx.globalAlpha = a; ctx.strokeStyle = rgb([92, 146, 142], 0.6); ctx.lineWidth = 1; ctx.beginPath();
      const c = (n) => [(quad[n * 8] + quad[n * 8 + 4]) / 2, (quad[n * 8 + 1] + quad[n * 8 + 5]) / 2];
      for (let e = 0; e < L.length; e += 2) { const p = c(L[e]), q = c(L[e + 1]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); }
      ctx.stroke();
      const T = GRAPH.trail, go = clock.trail * (T.length - 1), th = small ? 3.2 : 4.6; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.beginPath();
      for (let k = 0; k < T.length - 1; k++) { const f = om.clamp01(go - k); if (f <= 0) break; const p = c(T[k]), q = c(T[k + 1]); if (!k) ctx.moveTo(p[0], p[1]); ctx.lineTo(om.lerp(p[0], q[0], f), om.lerp(p[1], q[1], f)); }
      if (go > 0) { // a length of pink yarn: its shadow, the strand, and the twist
        ctx.save(); ctx.translate(1.8, 3.6); ctx.strokeStyle = "rgba(2,8,8,.45)"; ctx.lineWidth = th + 0.6; ctx.stroke(); ctx.restore(); ctx.strokeStyle = rgb(PINK); ctx.lineWidth = th; ctx.stroke();
        ctx.lineCap = "butt"; ctx.setLineDash([1.7, 3.9]); ctx.strokeStyle = rgb(mix(PINK, BG, 0.42), 0.75); ctx.lineWidth = th - 0.8; ctx.stroke(); ctx.lineDashOffset = 1.8; ctx.strokeStyle = rgb(mix(PINK, [255, 255, 255], 0.45), 0.7); ctx.stroke(); ctx.setLineDash([]); ctx.lineDashOffset = 0;
      }
      if (!reduce) { // thoughts travelling along the links
        const time = life[K.notes];
        for (let n = 0; n < (small ? 9 : 16); n++) {
          const t = time / 2.4 + n * 0.37, c0 = Math.floor(t), f = t - c0, e = Math.floor(noise(c0 * 31 + n, 95) * (L.length / 2)) * 2, p = c(L[e]), q = c(L[e + 1]), g = ease(f);
          ctx.globalAlpha = a * bump(f); ctx.fillStyle = rgb(PAPER); ctx.beginPath(); ctx.arc(om.lerp(p[0], q[0], g), om.lerp(p[1], q[1], g), small ? 1.7 : 2.3, 0, 7); ctx.fill();
        }
        if (clock.trail >= 1) { const f = (((time * 0.42) % 1) * 1.6 - 0.2) * (T.length - 1), k = Math.floor(f); if (f >= 0 && k < T.length - 1) { const p = c(T[k]), q = c(T[k + 1]); ctx.globalAlpha = a; ctx.fillStyle = rgb(mix(PINK, PAPER, 0.6)); ctx.beginPath(); ctx.arc(om.lerp(p[0], q[0], f - k), om.lerp(p[1], q[1], f - k), 4, 0, 7); ctx.fill(); } }
      }
      ctx.globalAlpha = 1;
    }
    if (name === "home" && a < 0.999) {
      const o = project(0, 0, 0); ctx.globalAlpha = a;
      marks.home.forEach((_, k) => widget(o, k));
      ctx.globalAlpha = 1;
    }
  }
  const widget = (o, k) => { // a card cut from dark paper
    const [name, [x, y, w, h]] = marks.home[k], X = o.x + x + marks.slide[k], Y = o.y + y, held = Math.min(1, Math.abs(Math.sin((marks.slide[k] / (Math.abs(k % 2 ? marks.shift.top : marks.shift.low) || 1)) * Math.PI))) * 0.7;
    marks.cards ??= {}; const P = (marks.cards[k] ??= PA.path(PA.edge(0, 0, w, h, 1.5, name.length * 13, 15)));
    ctx.save(); ctx.translate(X, Y); ctx.fillStyle = rgb(mix([33, 62, 60], [43, 79, 76], held)); softly(10 + 16 * held, 2 + 4 * held, 5 + 9 * held, 0.6); ctx.fill(P); plainly(); grained(P, 0, 0, 0.6); ctx.strokeStyle = rgb([58, 98, 95]); ctx.lineWidth = 1; ctx.stroke(P); ctx.restore();
  };
  function settledHome(fog) { // each widget is a card with its own pages on it, so one can pass over another
    const o = project(0, 0, 0);
    [["mood", 0], ["ring", 1], ["checks", 3], ["bars", 2]].forEach(([g, k]) => { ctx.globalAlpha = 1; widget(o, k); for (let i = marks.group[g][0]; i < marks.group[g][1]; i++) sheet(i, fog); OVER.home(1, k); });
  }
  function trailSpots(a) {
    return GRAPH.trail.map((n, k) => {
      const f = a * om.clamp01((clock.trail * (GRAPH.trail.length - 1) - k) * 3 + 1), size = small ? 12 : 15;
      const s = small ? TITLES[n] : `${TITLES[n]}, ${MONTHS[dateOf(n).getUTCMonth()]} ${dateOf(n).getUTCDate()}`;
      ctx.font = `${size}px ${SERIF}`; const w = ctx.measureText(s).width;
      return { s, f, size, w, x: Math.min((quad[n * 8] + quad[n * 8 + 4]) / 2 + 16, W - w - 18), y: (quad[n * 8 + 1] + quad[n * 8 + 5]) / 2 + 5 };
    });
  }
  function clearFor(spots) { // notes behind a label step back so the words can be read
    for (let i = 0; i < N; i++) {
      if (GRAPH.trail.includes(i)) continue;
      const x = (quad[i * 8] + quad[i * 8 + 4]) / 2, y = (quad[i * 8 + 1] + quad[i * 8 + 5]) / 2;
      let away = 0;
      for (const t of spots) { const dx = Math.max(t.x - x, 0, x - t.x - t.w), dy = Math.max(t.y - 12 - y, 0, y - t.y - 2); away = Math.max(away, t.f * om.clamp01((18 - Math.hypot(dx, dy)) / 8)); }
      if (away) { const cx = x, cy = y, g = 1 - 0.95 * away; for (let j = 0; j < 8; j += 2) { quad[i * 8 + j] = cx + (quad[i * 8 + j] - cx) * g; quad[i * 8 + j + 1] = cy + (quad[i * 8 + j + 1] - cy) * g; } if (g < 0.2) cur[i * S + 12] = 0; }
    }
  }

  // ---------- one frame ----------
  const pointer = { x: -1, y: -1, on: false };
  let sharp = 2, spin = -38, hover = HI, hoverPos = HI, lean = 0, amp = 1, last = 0, drawnP = -1, dirty = true, slow = 16, tick = 0, drew = false;
  const ringGap = (a, b) => { const d = Math.abs(a - b) % N; return Math.min(d, N - d); };

  function rest(only) { // the finished pose of one arrangement, or of all of them
    const is = (s) => s in K && (!only || only === s);
    if (is("habits")) year = 1; if (is("home")) marks.slide = [0, 0, 0, 0]; if (is("collections")) marks.lift.fill(0); if (is("files")) marks.files.lit = {}; if (is("mark")) ringTurn = 0;
  }
  function frame(P, now) {
    // if this machine can't keep up at full sharpness, draw fewer pixels
    const gap = tick ? now - tick : 0; tick = now;
    if (drew && gap > 4 && gap < 200) { slow = slow * 0.9 + gap * 0.1; if (slow > 34 && dpr > 1) { sharp = dpr = Math.max(1, dpr - 0.5); slow = 16; canvas.width = W * dpr; canvas.height = V * dpr; dirty = true; } }
    drew = false;
    P = om.clamp(P, 0, STATES.length - 1); if (reduce) P = Math.round(P);
    // hold each pose: about 12 a second at rest and 16 while the scene changes, then smooth for the logo
    if (!reduce) { calm = ease((P - (STATES.length - 1.75)) / 0.6); beat = Math.floor(now / 166); }
    const hold = (pointer.on && P < 0.2 ? 40 : Math.abs(P - drawnP) > 0.0005 ? 62 : 83) * (1 - calm);
    if (!dirty && now - last < hold - 5) return;
    const dt = last ? Math.min(0.12, (now - last) / 1000) : 0;
    const k = Math.min(Math.floor(P), STATES.length - 2), t = P - k;
    const near = (n) => om.clamp01(1 - Math.abs(P - n) * 4.5);
    const moving = !reduce, live = moving && STATES.some((_, n) => near(n) > 0), busy = (near(K.journal) > 0 && clock.typed < 1) || (near(K.notes) > 0 && clock.trail < 1);
    if (!live && !busy && !dirty && P === drawnP) return;
    last = now; drawnP = P; dirty = false; drew = true;
    STATES.forEach((s, n) => {
      if (near(n)) { if (moving && P === n) life[n] += dt; return; }
      if (life[n]) rest(s); // out of sight: put everything back where the next visit expects it
      life[n] = 0;
    });

    if (STATES[k] === "wheel") {
      if (moving) spin += dt * 2.2 * (pointer.on ? 0.25 : 1);
      // ease the raised pages toward whichever page is under the pointer, the short way round
      let to = hover - hoverPos; if (to > N / 2) to -= N; if (to < -N / 2) to += N;
      hoverPos = (hoverPos + to * Math.min(1, dt * 9) + N) % N;
      lean += ((pointer.on ? 1 : 0) - lean) * Math.min(1, dt * 7);
      layWheel(spin + P * 40, (i) => { const d = ringGap(i, hoverPos); return amp * (i === HI ? 0 : Math.exp((-d * d) / 7) * (0.25 + 0.75 * lean)) + (!life[k] ? 0 : (1 - lean) * near(k) * 0.09 * ease(life[k] / 2) * Math.exp(-(ringGap(i, (HI + life[k] * 26) % N) ** 2) / 1400)) + (i === HI ? 1.1 - Math.min(amp, 1) * Math.exp((-d * d) / 9) * 0.1 : 0); });
    }
    // the solid arrangements drift a few degrees so their depth shows
    const sway = (n, m) => (n in K ? near(K[n]) * Math.sin(life[K[n]] * 0.42) * m : 0);
    camState = om.evalCameraRig3D(P * 100, camMoves, { ...camBase, ry: camBase.ry + sway("wheel", 5) + sway("book", 7) + sway("collections", 9), rx: camBase.rx + sway("wheel", 3) }).state;
    const e = om.AE_EASE.aeFlowSym(t), A = regions[k], B = regions[k + 1];
    offX = om.lerp(A.cx, B.cx, e) - W / 2; offY = om.lerp(A.cy, B.cy, e) - V / 2;
    blend(k, t);
    if (!reduce) STATES.forEach((s, n) => { const w = near(n); if (w > 0 && life[n] > 0) { if (s === "mark" && moving && P === n) ringTurn += dt * 14; IDLE[s]?.(ease(w) * ease(life[n] / 0.9), life[n]); } }); // eased in, so nothing jumps as it settles
    const of = (o, n, d) => o[STATES[n]] ?? d; loose = om.lerp(of(LOOSE, k, 0), of(LOOSE, k + 1, 0), e); flat = om.lerp(of(FLAT, k, 1), of(FLAT, k + 1, 1), e); rim = STATES[k] === "wheel" ? 1 - om.clamp01(t * 2) : 0; pile = near(K.journal) || 0;
    const low = (s) => (s === "files" || (s === "habits" && (small || V < 700)) ? 1 : 0); // keep the tear clear of small text
    PA.place(k, e, Math.max(near(K.mark) || 0, STATES[k + 1] === "mark" ? e : 0), beat, om.lerp(low(STATES[k]), low(STATES[k + 1]), e));
    floor = 0.5 + 0.2 * (near(K.book) || 0); solve();
    if (t > 0.12 && t < 0.98 && k > 0) depth[HI] = 1e5; // in flight the pink page is never covered

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, V);
    const say = STATES.map((_, n) => near(n));
    const spots = say[K.notes] > 0 ? trailSpots(say[K.notes]) : null; if (spots) clearFor(spots);
    STATES.forEach((s, n) => say[n] > 0 && under(s, say[n]));
    order.sort((a, b) => depth[a] - depth[b]);
    const fog = Math.max(near(K.wheel) || 0, near(K.book) || 0, 1 - Math.abs(t - 0.5) * 2);
    if (say[K.home] > 0.999) settledHome(fog); else for (let n = 0; n < N; n++) sheet(order[n], fog);
    STATES.forEach((s, n) => say[n] > 0 && OVER[s]?.(say[n]));
    spots?.forEach((t) => t.f > 0.02 && tag(t.s, t.x, t.y, t.size, t.f));
    if (say[K.wheel] > 0) wheelLabel(say[K.wheel]);
  }

  function wheelLabel(a) {
    if (pointer.on) { // which page is nearest the pointer? compare with each sheet's outer edge
      let best = hover, bd = 1e9;
      for (let i = 0; i <= HI; i++) { const q = i * 8, x = (quad[q] + quad[q + 2] + quad[q + 4] + quad[q + 6]) / 4, y = (quad[q + 1] + quad[q + 3] + quad[q + 5] + quad[q + 7]) / 4, d = (x - pointer.x) ** 2 + (y - pointer.y) ** 2 - depth[i] * 6; if (d < bd) { bd = d; best = i; } }
      if (best !== hover) hover = best;
    } else hover = HI;
    const i = Math.round(hoverPos) % N, show = ringGap(i, hover) < 2 ? hover : i, q = show * 8;
    // label the outer edge of the raised page
    const x = (quad[q] + quad[q + 2]) / 2, y = (quad[q + 1] + quad[q + 3]) / 2;
    const s = fmtDay.format(dateOf(show)) + (TITLES[show] ? `: ${TITLES[show]}` : ""); ctx.font = `15px ${SERIF}`; const w = ctx.measureText(s).width;
    if (y < 124) { const left = Math.min(quad[q], quad[q + 6]) - w - 20; if (left > W * 0.4 && V > 560) tag(s, left, Math.max(100, y + 26), 15, a); } // no room above it: go beside, or do without
    else tag(s, om.clamp(x, w / 2 + 16, W - w / 2 - 16), Math.max(96, y - 18), 15, a, "center");
  }

  function resize() {
    W = innerWidth; V = canvas.clientHeight || innerHeight; small = W < 900 && !(V <= 560 && W > V); dpr = Math.min(devicePixelRatio || 1, sharp);
    canvas.width = W * dpr; canvas.height = V * dpr; view.width = W; view.height = V;
    STATES.forEach((s, k) => { regions[k] = region(k); });
    STATES.forEach((s, k) => LAY[s]?.(regions[k], poses[k]));
    if ("wheel" in K) layWheel(spin, () => 0);
    dirty = true;
  }
  resize();

  return { frame, resize, STATES, K, clock, pointer, reduce, touch() { dirty = true; } };
})();
