// Headline lettering. Every letter is built from the same parts as the
// Commonplace wordmark: an 18-unit ring, straight stems, one round-capped line.
// Real text stays in the heading for search and screen readers; the drawn
// letters are decoration laid over it. "oo" interlocks, like the rings in the logo.
(() => {
  // name: [width, left side, right side, ...strokes]   sides: r round, s stem, d open
  const ring = (cx) => `M${cx + 9} 17A9 9 0 1 1 ${cx - 9} 17A9 9 0 1 1 ${cx + 9} 17`;
  const G = {
    a: [18, "r", "s", ring(9), "M18 8V26"],
    b: [18, "s", "r", "M0 -4V26", ring(9)],
    c: [16, "r", "d", "M15.4 10.6A9 9 0 1 0 15.4 23.4"],
    d: [18, "r", "s", ring(9), "M18 -4V26"],
    e: [18, "r", "d", "M0 17H18A9 9 0 1 0 15.4 23.4"],
    f: [10, "d", "d", "M10.5 -4H10A6 6 0 0 0 4 2V26", "M0 8H10"],
    g: [18, "r", "s", ring(9), "M18 8V29A9 9 0 0 1 1.8 34.4"],
    h: [14, "s", "s", "M0 -4V26", "M0 15a7 7 0 0 1 14 0v11"],
    i: [0, "s", "s", "M0 8V26", "M0 -.6V-.5"],
    j: [4, "d", "s", "M4 8V32a6 6 0 0 1 -6 6", "M4 -.6V-.5"],
    k: [12.5, "s", "d", "M0 -4V26", "M11.5 8L0 18.8", "M4.6 14.5L12.5 26"],
    l: [0, "s", "s", "M0 -4V26"],
    m: [28, "s", "s", "M0 26V8", "M0 15a7 7 0 0 1 14 0v11", "M14 15a7 7 0 0 1 14 0v11"],
    n: [14, "s", "s", "M0 26V8", "M0 15a7 7 0 0 1 14 0v11"],
    o: [18, "r", "r", ring(9)],
    p: [18, "s", "r", "M0 8V38", ring(9)],
    q: [18, "r", "s", ring(9), "M18 8V38"],
    r: [8, "s", "d", "M0 26V8", "M0 15a7 7 0 0 1 7 -7h1.4"],
    s: [13, "d", "d", "M12 11.4C11.2 9.2 9.2 8 6.7 8C3.5 8 1.2 9.8 1.2 12.4C1.2 18.6 12.8 15.2 12.8 21.5C12.8 24.2 10.3 26 7 26C4 26 1.5 24.7 .7 22.3"],
    t: [10.5, "d", "d", "M4 1V20a6 6 0 0 0 6 6h.5", "M0 8H10.5"],
    u: [14, "s", "s", "M0 8V19a7 7 0 0 0 14 0", "M14 8V26"],
    v: [15, "d", "d", "M0 8L7.5 26L15 8"],
    w: [24, "d", "d", "M0 8L6 26L12 8L18 26L24 8"],
    x: [13, "d", "d", "M0 8L13 26", "M13 8L0 26"],
    y: [15, "d", "d", "M0 8L7.5 26", "M15 8L2.5 38"],
    z: [13, "d", "d", "M0 8H13L0 26H13"],
    "'": [0, "d", "d", "M0 -4V1"],
    ",": [1, "d", "d", "M1 25.6L-.6 30.4"],
  };
  const GAP = { rr: 4.6, rs: 5.8, sr: 5.8, ss: 7.6, rd: 4, dr: 4, sd: 5, ds: 5, dd: 3.6 };
  const SW = 3.2, PAD = 2.2, TOP = -7, HEIGHT = 48; // 40 units = 1em

  function word(text, ink, n) {
    let x = 0, prev = null, body = "";
    for (let i = 0; i < text.length; i++) {
      const ch = text[i], g = G[ch];
      if (!g) throw new Error(`No lettering for "${ch}"`);
      if (prev !== null) x += ch === "o" && text[i - 1] === "o" ? -5.4 : GAP[prev + g[1]];
      body += `<g transform="translate(${x.toFixed(2)} 0)">${g.slice(3).map((d) => `<path d="${d}"/>`).join("")}</g>`;
      x += g[0]; prev = g[2];
    }
    const w = x + PAD * 2;
    return `<svg class="lw" viewBox="${-PAD} ${TOP} ${w.toFixed(2)} ${HEIGHT}" style="width:${(w / 40).toFixed(4)}em;--n:${n}" fill="none" stroke="url(#cut-${ink})" stroke-width="${SW}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  }

  // the letters are cut from grainy paper
  const defs = document.createElement("div"); defs.className = "vh"; defs.setAttribute("aria-hidden", "true");
  defs.innerHTML = `<svg width="1" height="1"><defs>${[["light", "#e8f3f2"], ["ink", "#132f2e"]].map(([id, c]) => `<pattern id="cut-${id}" width="220" height="220" patternUnits="userSpaceOnUse"><rect width="220" height="220" fill="${c}"/><image href="assets/grain.webp" width="220" height="220"/></pattern>`).join("")}</defs></svg>`;
  document.body.append(defs);

  document.querySelectorAll("[data-letter]").forEach((el) => {
    const text = el.textContent.trim().replace(/\s+/g, " "), drawn = text.toLowerCase().replace(/\u2019/g, "'");
    if ([...drawn].some((c) => c !== " " && !G[c])) return; // a letter we can't draw: the heading stays as type
    const plain = document.createElement("span"), art = document.createElement("span");
    plain.className = "vh"; plain.textContent = text;
    art.className = "lettering"; art.setAttribute("aria-hidden", "true"); art.innerHTML = drawn.split(" ").map((w, n) => word(w, el.closest(".make") ? "ink" : "light", n)).join(" ");
    el.replaceChildren(plain, art);
  });
})();
