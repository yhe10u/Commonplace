// Every keyboard shortcut in Commonplace as a list you can fold: the whole
// card, or one group at a time. What's folded is remembered.
import { createSignal, For, Show } from "solid-js";
import { ChevronDown } from "lucide-solid";
import { Counts } from "./Counts";

type Row = [keys: string, what: string, note?: string];
export const SHORTCUT_GROUPS: { name: string; rows: Row[] }[] = [
  { name: "Anywhere", rows: [
    ["⌘K", "Command palette and search"], ["⌘J", "Today's journal"], ["⌘N", "New note"], ["⇧⌘N", "Quick capture"],
    ["⌘L", "Log a book, film, show, game or album"], ["⌘\\", "Show or hide the sidebar"], ["⌥⌘R", "Switch between Write and Read"], ["⌘,", "Settings"],
  ] },
  { name: "Go to", rows: [["⌘1", "Home"], ["⌘2", "Journal"], ["⌘3", "Notes"], ["⌘4", "Habits"], ["⌘5", "Calendar"]] },
  { name: "Writing", rows: [
    ["[[", "Link a note, day or habit"], ["⌘B", "Bold"], ["⌘I", "Italic"], ["⇧⌘X", "Strikethrough"], ["⇧⌘H", "Highlight"], ["⌘E", "Inline code"],
    ["⌥⌘0", "Normal text"], ["⌥⌘1 – 3", "Heading 1 – 3"], ["⇧⌘7", "Numbered list"], ["⇧⌘8", "Bulleted list"], ["⇧⌘9", "Checklist"], ["⌥⌘F", "Footnote"],
    ["Tab", "Indent"], ["⇧Tab", "Outdent"], ["⌘S", "Save now", "it also saves as you type"],
  ] },
  { name: "Journal", rows: [["⌘[", "Previous day"], ["⌘]", "Next day"]] },
  { name: "Calendar", rows: [["← →", "Previous or next"], ["T", "Today"], ["N", "New event"], ["Drag", "Draw a time block on a day"]] },
  { name: "Quick capture", rows: [["⌘↩", "Save to the inbox"], ["⇧⌘↩", "Save and open"]] },
  { name: "Command palette", rows: [["↑ ↓", "Choose"], ["↩", "Run"], ["Esc", "Close"]] },
];

const KEY = "ltms-shortcuts-fold-2";
const load = (): Record<string, boolean> => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}"); } catch { return {}; } };
const [closed, setClosedSignal] = createSignal<Record<string, boolean>>(load());
const toggle = (k: string) => { const n = { ...closed(), [k]: !closed()[k] }; setClosedSignal(n); localStorage.setItem(KEY, JSON.stringify(n)); };

/** "⇧⌘X" → ⇧ ⌘ X as separate keys; "← →" → two keys; "⌥⌘1 – 3" → ⌥ ⌘ 1 – 3. */
function Keys(p: { keys: string }) {
  const parts = () => p.keys.split(" ").map((chunk) => {
    const mods = [...chunk].filter((c) => "⌃⌥⇧⌘".includes(c)), rest = [...chunk].filter((c) => !"⌃⌥⇧⌘".includes(c)).join("");
    return rest === "–" ? [rest] : [...mods, ...(rest ? [rest] : [])];
  });
  return <span class="sc-keys"><For each={parts()}>{(k) => <span class="sc-k"><For each={k}>{(c) => (c === "–" ? <span class="faint">–</span> : <kbd>{c}</kbd>)}</For></span>}</For></span>;
}

export default function Shortcuts(p: { quickCapture?: string }) {
  /** The groups, with your own quick-capture key (set in Settings) listed under Anywhere. */
  const groups = () => SHORTCUT_GROUPS.map((g) => (g.name === "Anywhere" && p.quickCapture ? { ...g, rows: [...g.rows, [p.quickCapture, "Quick capture from any app", "set under Quick capture above"] as Row] } : g));
  const total = () => groups().reduce((n, g) => n + g.rows.length, 0);
  return (
    <div class="card sc-card" classList={{ "sc-closed": !!closed()["all"] }}>
      <button class="sc-top" onClick={() => toggle("all")} aria-expanded={!closed()["all"]}>
        <h3>Shortcuts</h3>
        <Counts items={[[total(), "shortcut|shortcuts"], [groups().length, "group|groups"]]} />
        <ChevronDown size={16} class="sc-chev" />
      </button>
      <Show when={!closed()["all"]}>
        <div class="sc-groups">
          <For each={groups()}>
            {(g) => (
              <div class="sc-g" classList={{ "sc-closed": !!closed()[g.name] }}>
                <button class="sc-gh" onClick={() => toggle(g.name)} aria-expanded={!closed()[g.name]}>
                  <span>{g.name}</span><Counts items={[[g.rows.length, ""]]} /><ChevronDown size={14} class="sc-chev" />
                </button>
                <Show when={!closed()[g.name]}>
                  <div class="sc-rows">
                    <For each={g.rows}>
                      {([k, what, note]) => (
                        <div class="sc-row"><span>{what}</span><Show when={note}><span class="sc-note">{note}</span></Show><Keys keys={k} /></div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
