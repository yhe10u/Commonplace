// App icons: Lucide (ISC licence, lucide.dev). The UI used text symbols
// (⚙ ＋ ✕ …) as icons; `G` maps each to its Lucide icon, so menus, buttons
// and labels can keep passing the symbol and get a proper icon. Anything not
// in the map (a user's emoji on a habit or collection) is shown as it is.
import type { Component, JSX } from "solid-js";
import { createSignal, Match, Show, Switch } from "solid-js";
import { CP_BY_EMOJI, CP_BY_NAME, normEmoji, type CpIcon } from "../lib/commonplaceIcons";
import { currentIcon } from "../lib/migrate";
import { LUCIDE } from "../lib/lucideIcons";
import type { IconPack } from "../lib/api";
import {
  Archive, ArrowDown, ArrowDownLeft, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, ArrowUpRight, Calendar, CalendarDays, Check, ChevronLeft, ChevronRight,
  CircleDot, Columns3, Command, Copy, CornerDownRight, Diamond, Ellipsis, Feather, Flame, Folder, FolderOpen, Hash, Inbox, LayoutGrid, Library, Link,
  List, ListChecks, Lock, Moon, Network, Pencil, Plus, RefreshCw, RotateCcw, Rows3, Search, Settings, Smile, Sparkles, Square, SquareCheck, Star,
  Sun, SunMoon, Tag, Target, Timer, Trash2, TriangleAlert, Type, Undo2, X, Zap, House, Info, Clock, Image,
} from "lucide-solid";

type IconC = Component<{ size?: number | string; "stroke-width"?: number | string; class?: string }>;

/** Text symbol (as used across the app) → Lucide icon. */
const GLYPHS: Record<string, IconC> = {
  "⌂": House, "✎": Pencil, "◇": Diamond, "◉": CircleDot, "▦": LayoutGrid, "⚙": Settings, "📥": Inbox, "📁": Folder, "🗂": FolderOpen,
  "＋": Plus, "+": Plus, "✕": X, "×": X, "✓": Check, "→": ArrowRight, "←": ArrowLeft, "↑": ArrowUp, "↓": ArrowDown, "↗": ArrowUpRight, "↙": ArrowDownLeft,
  "↔": ArrowLeftRight, "↳": CornerDownRight, "↻": RefreshCw, "⟳": RefreshCw, "↺": RotateCcw, "↩": Undo2, "✦": Sparkles, "⧉": Copy, "☰": List,
  "▤": Rows3, "▥": Columns3, "⋯": Ellipsis, "🗑": Trash2, "🔥": Flame, "★": Star, "⌕": Search, "📚": Library, "☀": Sun, "◐": SunMoon, "☾": Moon,
  "🔗": Link, "🔒": Lock, "⚡": Zap, "⚠": TriangleAlert, "◎": Target, "⏱": Timer, "📅": Calendar, "🗓": CalendarDays, "#": Hash, "⌘": Command,
  "☑": SquareCheck, "▢": Square, "‹": ChevronLeft, "›": ChevronRight, "🙂": Smile, "🕸": Network, "Aa": Type, "✔": ListChecks, "🏷": Tag,
  "ℹ": Info, "🕒": Clock, "🖼": Image, "🗄": Archive, "🪶": Feather,
};

export const hasIcon = (g?: string) => !!g && !!GLYPHS[g.trim()];

// ---------- icon style ----------
// Content icons (habits, collections, templates, widgets) are stored as an
// emoji, "cp:<name>" or "custom:<pack>/<name>". How they're drawn depends on
// the icon style: Commonplace (default), Emoji, Lucide, or an imported pack.
export type IconStyle = string; // "cp" | "emoji" | "lucide" | "pack:<name>"
const STYLE_KEY = "cp-iconstyle";
const [iconStyle, setStyleSignal] = createSignal<IconStyle>(localStorage.getItem(STYLE_KEY) ?? "cp");
export { iconStyle };
export const setIconStyle = (s: IconStyle) => { localStorage.setItem(STYLE_KEY, s); setStyleSignal(s); };
/** Icon packs imported into the open vault. */
export const [iconPacks, setIconPacks] = createSignal<IconPack[]>([]);
export const refreshIconPacks = async () => {
  try { setIconPacks(await (await import("../lib/api")).api.iconPacks()); } catch { setIconPacks([]); }
};
const packIcon = (pack: string, name: string) => iconPacks().find((p) => p.name === pack)?.icons.find((i) => i.name === name)?.src;

type Drawn = { svg: string } | { C: IconC } | { src: string } | { text: string };
/** Work out how to draw a content icon in the current style. */
export function drawIcon(v: string | undefined, chrome = false): Drawn | null {
  const raw = currentIcon((v ?? "").trim());
  if (!raw) return null;
  if (raw.startsWith("custom:")) {
    const [pack, name] = raw.slice(7).split("/");
    const src = packIcon(pack, name);
    return src ? { src } : { svg: CP_BY_NAME.get("star")!.svg };
  }
  if (chrome && GLYPHS[raw]) return { C: GLYPHS[raw] };
  const named = raw.startsWith("cp:");
  const ic: CpIcon | undefined = named ? CP_BY_NAME.get(raw.slice(3)) : CP_BY_EMOJI.get(normEmoji(raw));
  if (ic) {
    const style = iconStyle();
    if (style === "emoji") return named ? (ic.emoji[0] ? { text: ic.emoji[0] } : { svg: ic.svg }) : { text: raw };
    if (style === "lucide" && LUCIDE[ic.lucide]) return { C: LUCIDE[ic.lucide] };
    if (style.startsWith("pack:")) { const src = packIcon(style.slice(5), ic.name); if (src) return { src }; }
    return { svg: ic.svg };
  }
  if (named) return { text: "" };
  if (GLYPHS[raw]) return { C: GLYPHS[raw] };
  return { text: raw };
}

/** Plain-text stand-in for an icon, for places that can't hold a picture (e.g. <option>). */
export const iconText = (v?: string) => {
  const raw = currentIcon((v ?? "").trim());
  if (raw.startsWith("cp:")) return CP_BY_NAME.get(raw.slice(3))?.emoji[0] ?? "";
  if (raw.startsWith("custom:")) return "";
  return raw;
};

function Drawing(p: { d: Drawn; size: number | string; class?: string }): JSX.Element {
  const d = p.d as any;
  return (
    <Switch fallback={<>{d.text}</>}>
      <Match when={d.svg}>
        <svg class={`lic lti ${p.class ?? ""}`} width={p.size} height={p.size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" innerHTML={d.svg} />
      </Match>
      <Match when={d.C}>{(() => { const C = d.C as IconC; return <C size={p.size} stroke-width={1.75} class={`lic ${p.class ?? ""}`} />; })()}</Match>
      <Match when={d.src}><img class={`lic ltimg ${p.class ?? ""}`} src={d.src} width={p.size} height={p.size} alt="" draggable={false} /></Match>
    </Switch>
  );
}

/** Interface symbol (⚙ ＋ ✕ …) as its icon; anything else is drawn as a content icon. */
export function G(p: { c?: string; size?: number; class?: string }): JSX.Element {
  return <Show when={drawIcon(p.c, true)} keyed>{(d) => <Drawing d={d} size={p.size ?? 15} class={p.class} />}</Show>;
}

/** A content icon (a habit's, collection's or template's), drawn in the chosen icon style. Scales with the text around it. */
export function Ico(p: { v?: string; size?: number | string; class?: string }): JSX.Element {
  return <Show when={drawIcon(p.v)} keyed>{(d) => <Drawing d={d} size={p.size ?? "1.15em"} class={p.class} />}</Show>;
}

/** Replace a leading symbol in a label ("＋ Event") with its icon. */
export function Label(p: { t: string; size?: number }): JSX.Element {
  const m = () => {
    const [first, ...rest] = p.t.split(" ");
    return hasIcon(first) && rest.length ? { g: first, text: rest.join(" ") } : null;
  };
  return (
    <Show when={m()} fallback={<>{p.t}</>}>
      {(x) => <><G c={x().g} size={p.size} /> {x().text}</>}
    </Show>
  );
}
