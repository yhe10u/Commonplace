// Starting layouts for Home. Each is a list of widgets on the 12-column grid.
// Collection widgets name the kind of collection they want ("$books"); when a
// template is applied that becomes the matching collection in the vault, and
// the widget is left out when the vault has none.
import type { Module, Widget } from "./api";

type Part = Omit<Widget, "id">;
export interface HomeTemplate { id: string; name: string; icon: string; desc: string; widgets: Part[] }

const w = (type: string, x: number, y: number, ww: number, h: number, config: Record<string, any> = {}): Part => ({ type, x, y, w: ww, h, config });
const score = (metric: string, x: number, y: number) => w("scorecard", x, y, 3, 1, { metric });

export const HOME_TEMPLATES: HomeTemplate[] = [
  {
    id: "balanced", name: "Balanced", icon: "◐", desc: "A bit of everything: journal prompt, scorecards, links, habits, calendar, charts and notes. The layout new vaults start with.",
    widgets: [
      w("greeting", 0, 0, 6, 2), score("journal_streak", 6, 0), score("habits_today", 9, 0), score("mood_avg_30", 6, 1), score("habit_rate_30", 9, 1),
      w("launchpad", 0, 2, 5, 3, { title: "Launchpad", tiles: [] }), w("habits_today", 5, 2, 4, 3), w("calendar", 9, 2, 3, 3),
      w("chart", 0, 5, 7, 3, { days: 30 }), w("heatmap", 7, 5, 5, 3),
      w("journal_recent", 0, 8, 5, 3), w("notes_inbox", 5, 8, 4, 3), w("random_note", 9, 8, 3, 3),
    ],
  },
  {
    id: "minimal", name: "Minimal", icon: "○", desc: "Only what you need today: write, tick off habits, see the month.",
    widgets: [w("greeting", 0, 0, 8, 2), w("calendar", 8, 0, 4, 3), w("habits_today", 0, 2, 8, 3)],
  },
  {
    id: "journal", name: "Journaling", icon: "✎", desc: "For writing every day: a big prompt, your streak and mood over time, recent entries and an old idea to revisit.",
    widgets: [
      w("greeting", 0, 0, 8, 2), w("scorecard", 8, 0, 4, 1, { metric: "journal_streak" }), w("scorecard", 8, 1, 4, 1, { metric: "entries_total" }),
      w("chart", 0, 2, 8, 3, { days: 90, title: "Mood & energy" }), w("random_note", 8, 2, 4, 3, { title: "From your notes" }),
      w("journal_recent", 0, 5, 6, 4), w("note", 6, 5, 6, 2, { title: "Prompts", text: "What went well today?\nWhat drained me?\nWhat am I looking forward to?\nOne thing I learned." }),
      score("mood_avg_30", 6, 7), score("energy_avg_30", 9, 7),
    ],
  },
  {
    id: "habits", name: "Habit building", icon: "◉", desc: "Habits first: today's list, a year heatmap, streaks and completion rates.",
    widgets: [
      score("habits_today", 0, 0), score("habit_rate_30", 3, 0), score("perfect_days", 6, 0), score("longest_streak", 9, 0),
      w("habits_today", 0, 1, 5, 4), w("heatmap", 5, 1, 7, 4),
      w("chart", 0, 5, 7, 3, { days: 30, title: "Habits & mood" }), w("greeting", 7, 5, 5, 2),
    ],
  },
  {
    id: "student", name: "Student", icon: "🎓", desc: "Classes and deadlines up front: the week ahead, assignments and courses if you track them, and an inbox for lecture ideas.",
    widgets: [
      w("upcoming", 0, 0, 5, 3, { days: 7, title: "This week" }), w("calendar", 5, 0, 3, 3), w("habits_today", 8, 0, 4, 3),
      w("collection_list", 0, 3, 6, 3, { module: "$tasks", limit: 8 }), w("collection_list", 6, 3, 6, 3, { module: "$courses", limit: 8 }),
      w("notes_inbox", 0, 6, 4, 3, { title: "To process" }), w("greeting", 4, 6, 8, 2),
      w("launchpad", 4, 8, 8, 2, { title: "School links", tiles: [] }),
    ],
  },
  {
    id: "planner", name: "Week planner", icon: "▦", desc: "Plan the next two weeks: upcoming events, a month calendar, open tasks and a scratchpad for priorities.",
    widgets: [
      w("upcoming", 0, 0, 6, 4, { days: 14, title: "Next two weeks" }), w("calendar", 6, 0, 3, 3), w("note", 9, 0, 3, 3, { title: "Top 3 this week", text: "1. \n2. \n3. " }),
      w("collection_list", 6, 3, 6, 3, { module: "$tasks", limit: 10 }),
      w("habits_today", 0, 4, 6, 3), w("greeting", 0, 7, 12, 2),
    ],
  },
  {
    id: "notes", name: "Knowledge garden", icon: "✦", desc: "For a Zettelkasten: fleeting notes to process, notes resurfaced at random and a scratchpad for half-formed ideas.",
    widgets: [
      w("notes_inbox", 0, 0, 5, 4, { title: "Inbox" }), w("random_note", 5, 0, 4, 2, { title: "Rediscover" }), w("random_note", 9, 0, 3, 2, { title: "And another" }),
      w("note", 5, 2, 7, 2, { title: "Half-formed ideas", text: "" }),
      w("journal_recent", 0, 4, 5, 3), w("greeting", 5, 4, 7, 2),
    ],
  },
  {
    id: "media", name: "Reading & watching", icon: "📚", desc: "Your trackers on show: what you're reading and watching with covers, and how much you've finished.",
    widgets: [
      w("collection_stat", 0, 0, 3, 1, { module: "$books" }), w("collection_stat", 3, 0, 3, 1, { module: "$watch" }), score("journal_streak", 6, 0), score("habits_today", 9, 0),
      w("collection_list", 0, 1, 6, 3, { module: "$books", style: "covers", limit: 8 }), w("collection_list", 6, 1, 6, 3, { module: "$watch", style: "covers", limit: 8 }),
      w("collection_chart", 0, 4, 6, 3, { module: "$books", field: "$status" }), w("greeting", 6, 4, 6, 2),
    ],
  },
];

const WANTS: Record<string, RegExp> = {
  $books: /book|read/i,
  $watch: /movie|film|show|anime|watch/i,
  $tasks: /task|assign|to-?do|project/i,
  $courses: /course|class|subject/i,
};

/** Turn a template into widgets for this vault. `keep` carries over Launchpad tiles. */
export function instantiate(t: HomeTemplate, modules: Module[], keepTiles?: any[]): Widget[] {
  const used = new Set<string>();
  const out: Widget[] = [];
  const dropped: Part[] = [];
  const stamp = Date.now().toString(36);
  t.widgets.forEach((p, i) => {
    const config = structuredClone(p.config);
    if (typeof config.module === "string" && config.module.startsWith("$")) {
      const re = WANTS[config.module];
      const all = modules.filter((m) => re?.test(`${m.id} ${m.name}`));
      // a second list of the same kind should show a different collection if there is one
      const m = all.find((x) => !used.has(`${p.type}:${x.id}`)) ?? all[0];
      if (!m) { dropped.push(p); return; }
      used.add(`${p.type}:${m.id}`);
      config.module = m.id;
      if (config.field === "$status") {
        const f = m.fields.find((f) => f.type === "status") ?? m.fields.find((f) => f.type === "select");
        if (!f) { dropped.push(p); return; }
        config.field = f.key;
      }
    }
    if (p.type === "launchpad" && keepTiles?.length) config.tiles = structuredClone(keepTiles);
    out.push({ ...p, id: `w-${stamp}-${i}`, config });
  });
  // a widget left out shouldn't leave a hole: let its neighbour on the same row take the space
  for (const d of dropped) {
    const n = out.find((o) => o.y === d.y && o.h === d.h && (o.x + o.w === d.x || d.x + d.w === o.x));
    if (n) { n.w += d.w; n.x = Math.min(n.x, d.x); }
  }
  return out;
}
