// App icons: Lucide (ISC licence, lucide.dev). The UI used text symbols
// (⚙ ＋ ✕ …) as icons; `G` maps each to its Lucide icon, so menus, buttons
// and labels can keep passing the symbol and get a proper icon. Anything not
// in the map (a user's emoji on a habit or collection) is shown as it is.
import type { Component, JSX } from "solid-js";
import { Show } from "solid-js";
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

/** Render a symbol as its Lucide icon (or as text when there's no match). */
export function G(p: { c?: string; size?: number; class?: string }): JSX.Element {
  const I = () => (p.c ? GLYPHS[p.c.trim()] : undefined);
  return (
    <Show when={I()} fallback={<>{p.c}</>}>
      {(Ic) => {
        const C = Ic();
        return <C size={p.size ?? 15} stroke-width={1.75} class={`lic ${p.class ?? ""}`} />;
      }}
    </Show>
  );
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
