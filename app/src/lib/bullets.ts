// Bullet styles for lists in the editor and the reader. The file keeps ordinary `-` markers;
// only how a bullet is drawn changes. Each style has a glyph for the first three nesting levels.
import { createSignal } from "solid-js";

export interface BulletStyle { id: string; label: string; glyphs: [string, string, string] }
export const BULLET_STYLES: BulletStyle[] = [
  { id: "dot", label: "Dots", glyphs: ["•", "◦", "▪"] },
  { id: "dash", label: "Dashes", glyphs: ["–", "–", "–"] },
  { id: "arrow", label: "Arrows", glyphs: ["➤", "▸", "›"] },
  { id: "diamond", label: "Diamonds", glyphs: ["◆", "◇", "▪"] },
  { id: "star", label: "Stars", glyphs: ["✦", "✧", "·"] },
  { id: "square", label: "Squares", glyphs: ["■", "□", "▪"] },
  { id: "circle", label: "Circles", glyphs: ["●", "○", "◦"] },
  { id: "raw", label: "As typed (-)", glyphs: ["-", "-", "-"] },
];

const KEY = "cp-bullets";
const read = () => { const v = localStorage.getItem(KEY); return BULLET_STYLES.some((s) => s.id === v) ? v! : "dot"; };
const [style, setStyle] = createSignal(read());
export const bulletStyle = style;
export const setBulletStyle = (id: string) => { localStorage.setItem(KEY, id); setStyle(id); };
export const glyphFor = (depth: number) => (BULLET_STYLES.find((s) => s.id === style()) ?? BULLET_STYLES[0]).glyphs[Math.min(depth, 2)];
