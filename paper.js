// The handmade look shared by every page: torn edges, paper backings for buttons and
// cards, and two big torn sheets lying on the table. The textures are in assets/.
// Everything is seeded, so an edge tears the same way on every visit.
window.CP_PAPER = (() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const rng = (s) => () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const lerp = (a, b, t) => a + (b - a) * t;
  const grain = new Image(); grain.src = "assets/grain.webp";
  const ready = grain.decode ? grain.decode().then(() => true, () => false) : new Promise((r) => { grain.onload = () => r(true); grain.onerror = () => r(false); });

  // An edge from (x0,y0) to (x1,y1) that wanders off the line, coarse and fine.
  function tear(x0, y0, x1, y1, amp, seed, step = 9) {
    const r = rng(seed), len = Math.hypot(x1 - x0, y1 - y0) || 1, n = Math.max(2, Math.round(len / step)), nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
    const slow = Array.from({ length: Math.ceil(n / 7) + 2 }, () => r() * 2 - 1), out = [];
    for (let i = 0; i <= n; i++) { const q = i / 7, a = Math.floor(q), b = q - a, s = lerp(slow[a], slow[a + 1], b * b * (3 - 2 * b)), v = (s * 0.72 + (r() * 2 - 1) * 0.3) * amp; out.push([x0 + ((x1 - x0) * i) / n + nx * v, y0 + ((y1 - y0) * i) / n + ny * v]); }
    return out;
  }
  // The outline of a torn piece. `sides` says which edges are torn: t, r, b, l.
  function edge(x, y, w, h, amp, seed, step, sides = "trbl") {
    const a = (s) => (sides.includes(s) ? amp : 0);
    return [...tear(x, y, x + w, y, a("t"), seed, step), ...tear(x + w, y, x + w, y + h, a("r"), seed + 1, step), ...tear(x + w, y + h, x, y + h, a("b"), seed + 2, step), ...tear(x, y + h, x, y, a("l"), seed + 3, step)];
  }
  const path = (pts, p = new Path2D()) => { pts.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y))); p.closePath(); return p; };

  // ---------- paper behind real text and links ----------
  // Puts a torn sheet behind an element. The words stay ordinary HTML on top of it.
  const OUT = 10, KINDS = { btn: [1.9, 7, 2], card: [2.6, 11, 2.4], page: [6, 13, 4], bar: [4, 12, 3] };
  const cut = (el) => {
    const w = el.offsetWidth, h = el.offsetHeight; if (!w || !h) return;
    if (el._torn.kind === "tab") { const c = 7, d = 5; el._torn.i[1].style.clipPath = `path("M0 ${h}L${d} ${c}Q${d + 1.5} 0 ${d + c + 2} 0H${w - d - c - 2}Q${w - d - 1.5} 0 ${w - d} ${c}L${w} ${h}Z")`; return; } // an index tab
    const { kind, sides, seed } = el._torn, [amp, step, lip] = KINDS[kind], poly = (grow, sd) => `polygon(${edge(OUT - (sides.includes("l") ? grow : OUT), OUT - (sides.includes("t") ? grow : OUT), w + (sides.includes("l") ? grow : OUT) + (sides.includes("r") ? grow : OUT), h + (sides.includes("t") ? grow : OUT) + (sides.includes("b") ? grow : OUT), amp, sd, step, sides).map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(",")})`;
    const [a, b] = el._torn.i; a.style.clipPath = poly(lip, seed + 20); b.style.clipPath = poly(0, seed);
  };
  const sizes = "ResizeObserver" in window ? new ResizeObserver((es) => es.forEach((e) => cut(e.target))) : null;
  let made = 0;
  function dress(el, kind, sides = "trbl") {
    if (!el || el._torn) return;
    const s = document.createElement("span"), a = document.createElement("i"), b = document.createElement("i"); s.className = `torn torn-${kind}`; s.setAttribute("aria-hidden", "true"); s.append(a, b); el.prepend(s); el.classList.add("papered");
    el._torn = { kind, sides, seed: 40 + made++ * 17, i: [a, b] }; cut(el); sizes?.observe(el, { box: "border-box" });
  }
  if (document.documentElement.classList.contains("js")) {
    document.querySelectorAll(".btn").forEach((el) => dress(el, "btn"));
    document.querySelectorAll("[data-torn]").forEach((el) => { const [kind, sides] = el.dataset.torn.split(" "); dress(el, kind, sides); });
  }

  // ---------- the two big sheets on the table ----------
  const COLORS = [["rgb(33,61,59)", "rgb(73,97,96)"], ["rgb(27,51,50)", "rgb(68,89,88)"]], PAD = 70;
  const table = document.createElement("div"); table.id = "table"; table.setAttribute("aria-hidden", "true");
  const sheets = COLORS.map(() => { const c = document.createElement("canvas"); table.append(c); return c; });
  document.body.prepend(table);
  const scenes = !!document.getElementById("pages"); // a reading page has small text down to the footer: its sheets lie straight and out of the way
  let W = 0, V = 0, long = 0, small = false, split = 0, arrive = reduce ? 1 : 0, pose = [0, 0, 0, 0, scenes ? 0 : 1], painted = false;
  function paint() {
    W = innerWidth; V = table.clientHeight || innerHeight; small = W < 900 && !(V <= 560 && W > V); long = Math.hypot(W, V) * 1.2;
    const pin = document.querySelector(".step .pin"); split = small && pin ? parseFloat(getComputedStyle(pin).paddingTop) - 22 : 0;
    const k = Math.min(devicePixelRatio || 1, 1.5), deep = small ? V * 0.62 : Math.max(W, V) * 0.36;
    sheets.forEach((c, n) => {
      const d = n ? Math.max(W * 0.2, 120) : deep, x = c.getContext("2d"), line = (dy, seed) => path([...tear(0, PAD + dy, long, PAD + dy, 8, seed, 8), [long, d + PAD], [0, d + PAD]]);
      c.width = Math.ceil(long * k); c.height = Math.ceil((d + PAD) * k); c.style.width = `${long}px`; c.style.height = `${d + PAD}px`; c.style.left = `${-long / 2}px`; c.style.top = `${-PAD}px`; c.style.transformOrigin = `50% ${PAD}px`;
      x.scale(k, k); x.shadowColor = "rgba(0,5,5,.62)"; x.shadowBlur = 32 * k; x.shadowOffsetX = -4 * k; x.shadowOffsetY = -6 * k; x.fillStyle = COLORS[n][1]; x.fill(line(0, 300 + n)); x.shadowColor = "transparent";
      const p = line(4.5, 340 + n); x.fillStyle = COLORS[n][0]; x.fill(p);
      if (grain.complete && grain.naturalWidth) { const g = x.createPattern(grain, "repeat"); g.setTransform(new DOMMatrix([0.86, 0.1, -0.1, 0.86, n * 200, 0])); x.globalAlpha = 0.55; x.fillStyle = g; x.fill(p); }
    });
    painted = true; place(...pose);
  }
  const noise = (i, k) => { const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v); };
  // Each scene nudges the sheets a little. `away` slides both off the table; `tuck` only the bottom one, where its edge would run through small text.
  function place(k, e, away, beat, tuck = 0) {
    pose = [k, e, away, beat, tuck]; if (!painted) return;
    const at = (n, j) => lerp(noise(k, 201 + n * 2 + j), noise(k + 1, 201 + n * 2 + j), e), off = Math.min(1, away + (1 - arrive)), jig = (noise(beat, 7) - 0.5) * 0.14 * (1 - away) * (reduce ? 0 : 1);
    // on a phone the words of each section lie on the bottom sheet; on a wide screen it stays below them
    const hero = small && split ? Math.max(0, 1 - (k + e) * 1.6) * (document.querySelector(".hero") ? 1 : 0) : 0;
    const y = small && split ? lerp(split + at(0, 0) * 6 + tuck * 7, V * 0.93, hero) : V * lerp(0.9, 0.97, at(0, 0)) + tuck * V * 0.3, turn = small && split ? lerp(-1.3, 0.9, at(0, 1)) : lerp(-7, -0.5, at(0, 1));
    sheets[0].style.transform = `translate(${W / 2}px,${y + off * V * 0.6}px) rotate(${turn + jig}deg)`;
    sheets[1].style.transform = `translate(${W * (small ? 0.99 : scenes ? lerp(0.925, 0.985, at(1, 0)) : 0.967) + off * W * 0.35}px,${V / 2}px) rotate(${-90 + (small ? 0.5 : scenes ? lerp(-3, 4, at(1, 1)) : 0) - jig}deg)`;
  }
  let lastW = 0;
  addEventListener("resize", () => { if (innerWidth === lastW && matchMedia("(pointer: coarse)").matches) return; lastW = innerWidth; paint(); });
  lastW = innerWidth; paint();
  ready.then((ok) => {
    if (ok) paint();
    if (reduce) return;
    let n = 0; const t = setInterval(() => { n++; arrive = 1 - (1 - n / 9) ** 3; if (n >= 9) { arrive = 1; clearInterval(t); } place(...pose); }, 80); // slid in by hand
  });

  return { rng, tear, edge, path, grain, ready, dress, place, reduce };
})();
