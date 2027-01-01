// Toggle lists, as they are written in a page (Obsidian draws the same lines as foldable callouts):
//
//   > [!toggle]- Title          > [!private]- Title
//   > what's inside             > cp-sealed:1:…        (one line of ciphertext)

export const SEALED = "cp-sealed:1:";
const SEALED_RUN = /cp-sealed:1:[A-Za-z0-9_-]{40,}/;

export const isSealedLine = (line: string) => SEALED_RUN.test(line);

/** A page's text without the ciphertext of private toggles, for counting and reading. */
export const visibleText = (body: string) =>
  body.includes(SEALED) ? body.split("\n").filter((l) => !isSealedLine(l)).join("\n") : body;

/** `>` marks (with the spaces around them), then `[!toggle]-`, then the title. */
export const HEADER = /^((?:[ \t]*>)+)[ \t]?\[!(toggle|private)\][-+]?[ \t]?(.*)$/i;
const SEALED_ROW = /^((?:[ \t]*>)+)[ \t]*(cp-sealed:1:[A-Za-z0-9_-]{40,})[ \t]*$/;
const QUOTE = /^((?:[ \t]*>)+)[ \t]?/;

export const quoteDepth = (line: string) => (QUOTE.exec(line)?.[1].split(">").length ?? 1) - 1;

/** How much of a content line is the `>` marks of the toggle it sits in, `depth` deep. */
export function markLength(line: string, depth: number) {
  const m = new RegExp(`^(?:[ \\t]*>){${depth}}[ \\t]?`).exec(line);
  return m ? m[0].length : 0;
}

export interface Toggle {
  kind: "toggle" | "private";
  /** Line numbers, from 0: the title line and the last line that belongs to it. */
  start: number;
  end: number;
  depth: number;
  title: string;
  /** Where the title starts in its line. */
  titleAt: number;
  sealed?: string;
}

/** The lines that belong to a code block, each with the last line of that block (-1: never closed).
 *  A fence inside a quote ends with the quote. */
export function fences(lines: string[]) {
  const out = new Map<number, number>();
  let mark = "", depth = 0, open: number[] = [];
  const close = (end: number) => { for (const n of open) out.set(n, end); open = []; mark = ""; };
  for (let i = 0; i < lines.length; i++) {
    const d = quoteDepth(lines[i]);
    if (mark && d < depth) close(i - 1);
    const f = /^(?:[ \t]*>)*[ \t]*(```+|~~~+)/.exec(lines[i]);
    // ``` followed by more backticks on the same line is inline code, not a fence
    if (!mark) { if (f && !(f[1][0] === "`" && lines[i].slice(f[0].length).includes("`"))) { mark = f[1]; depth = d; open = [i]; } continue; }
    open.push(i);
    if (f && d === depth && f[1].startsWith(mark)) close(i);
  }
  close(-1);
  return out;
}

/** Every toggle in these lines, outer ones before the ones inside them. */
export function findToggles(lines: string[]): Toggle[] {
  const out: Toggle[] = [];
  const fenced = fences(lines);
  for (let i = 0; i < lines.length; i++) {
    const h = HEADER.exec(lines[i]);
    if (!h) continue;
    // an example in a code block stays as typed. Real ciphertext is never an example, and
    // must stay in one piece even under a fence that is still being typed.
    if (fenced.has(i) && h[2].toLowerCase() !== "private") continue;
    const depth = quoteDepth(lines[i]);
    const kind = h[2].toLowerCase() as Toggle["kind"];
    const title = h[3];
    const titleAt = lines[i].length - title.length;
    if (kind === "private") {
      const s = SEALED_ROW.exec(lines[i + 1] ?? "");
      if (s && quoteDepth(lines[i + 1]) === depth) out.push({ kind, start: i, end: i + 1, depth, title, titleAt, sealed: s[2] });
      continue;
    }
    let end = i;
    while (end + 1 < lines.length) {
      const next = lines[end + 1];
      const d = quoteDepth(next);
      if (d < depth || (d === depth && HEADER.test(next))) break;
      end++;
    }
    out.push({ kind, start: i, end, depth, title, titleAt });
  }
  return out;
}

/** For each line of a toggle: how many characters belong to the toggle and stay as they are when
 *  the line is formatted. -1 means leave the line alone (a title, a private toggle). */
export function keptMarks(lines: string[]) {
  const kept = new Map<number, number>();
  for (const t of findToggles(lines)) { // outer ones first, so inner ones have the last word
    kept.set(t.start, -1);
    if (t.kind === "private") kept.set(t.end, -1);
    else for (let n = t.start + 1; n <= t.end; n++) kept.set(n, markLength(lines[n], t.depth));
  }
  return kept;
}
