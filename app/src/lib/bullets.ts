// Bullet styles for lists in the editor and the reader. The file keeps ordinary `-` markers;
// only how a bullet is drawn changes. Each style has a glyph for the first three nesting levels.
import { persistedChoice } from "./persisted";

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

export const [bulletStyle, setBulletStyle] = persistedChoice("cp-bullets", BULLET_STYLES.map((s) => s.id), "dot");
export const glyphFor = (depth: number) => (BULLET_STYLES.find((s) => s.id === bulletStyle()) ?? BULLET_STYLES[0]).glyphs[Math.min(depth, 2)];
