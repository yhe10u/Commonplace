// Pick a content icon: from the Commonplace set, any emoji, or an imported icon pack.
// Stores "cp:<name>", the emoji itself, or "custom:<pack>/<name>".
import { createMemo, createSignal, For, Show } from "solid-js";
import { CP_BY_EMOJI, CP_CATEGORIES, CP_ICONS, normEmoji } from "../lib/commonplaceIcons";
import { iconPacks, Ico } from "./Icon";

const EXTRA_EMOJI = "😀 😌 🥳 🤓 🧐 😴 🤒 🥰 ✌️ 👍 👏 💪 🙌 🫶 🧩 🪁 🛹 ⚽ 🏀 🎾 🏐 🥊 🧗 🏄 🚣 🎿 ⛳ 🎣 🧶 🪡 🧵 🪵 🔨 🛠 🔧 🧰 🪜 🧯 🕯 🛋 🪞 🧴 🪥 🧼 🛁 🍌 🍓 🥑 🥦 🥕 🍞 🧀 🍣 🍜 🍰 🍪 🍫 🥤 🧃 🍺 🐢 🦊 🦉 🐝 🦋 🐌 🌻 🌙 ⭐ 🌈 🔭 🧬 💉 🩹 🧾 📎 📏 🗃 🗳 ⚙️ 🧲 🔋 🔌 💾 📡 🛰 🎈 🎊 🪅 🎂 🕹 🧸 🪀 🎭 🎤 🎷 🎺 🪕".split(" ");

export function IconPicker(p: { value: string; onChange: (v: string) => void }) {
  const tabs = () => ["Commonplace", "Emoji", ...iconPacks().map((x) => x.name)];
  const startTab = () => (p.value.startsWith("custom:") ? p.value.slice(7).split("/")[0] : p.value.startsWith("cp:") || CP_BY_EMOJI.has(normEmoji(p.value)) || !p.value ? "Commonplace" : "Emoji");
  const [tab, setTab] = createSignal(startTab());
  const [q, setQ] = createSignal("");
  const ql = () => q().trim().toLowerCase();

  const builtIn = createMemo(() => CP_ICONS.filter((x) => !ql() || `${x.name} ${x.label} ${x.cat}`.toLowerCase().includes(ql())));
  const emojis = createMemo(() => {
    const all = [...new Set([...CP_ICONS.flatMap((x) => x.emoji.slice(0, 1)), ...EXTRA_EMOJI])];
    if (!ql()) return all;
    return all.filter((e) => { const ic = CP_BY_EMOJI.get(normEmoji(e)); return ic && `${ic.name} ${ic.label}`.toLowerCase().includes(ql()); });
  });
  const pack = () => iconPacks().find((x) => x.name === tab());
  const packIcons = createMemo(() => (pack()?.icons ?? []).filter((x) => !ql() || x.name.includes(ql())));
  const selected = (v: string) => p.value === v || (tab() === "Commonplace" && v.startsWith("cp:") && CP_BY_EMOJI.get(normEmoji(p.value))?.name === v.slice(3));

  return (
    <div class="ipk">
      <div class="ipk-top">
        <span class="ipk-cur" title="Current icon"><Ico v={p.value} /></span>
        <div class="seg">
          <For each={tabs()}>{(t) => <button class={tab() === t ? "on" : ""} onClick={() => setTab(t)}>{t}</button>}</For>
        </div>
        <input class="input ipk-q" placeholder="Search icons" value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
      </div>
      <div class="ipk-grid">
        <Show when={tab() === "Commonplace"}>
          <For each={ql() ? [null] : CP_CATEGORIES}>
            {(cat) => (
              <>
                <Show when={cat}><div class="ipk-cat">{cat}</div></Show>
                <For each={builtIn().filter((x) => !cat || x.cat === cat)}>
                  {(x) => <button class="ipk-i" classList={{ sel: selected(`cp:${x.name}`) }} title={x.name} onClick={() => p.onChange(`cp:${x.name}`)}><Ico v={`cp:${x.name}`} size={18} /></button>}
                </For>
              </>
            )}
          </For>
        </Show>
        <Show when={tab() === "Emoji"}>
          <For each={emojis()}>{(e) => <button class="ipk-i emo" classList={{ sel: p.value === e }} onClick={() => p.onChange(e)}>{e}</button>}</For>
        </Show>
        <Show when={pack()}>
          <For each={packIcons()}>
            {(x) => { const v = `custom:${pack()!.name}/${x.name}`; return <button class="ipk-i" classList={{ sel: p.value === v }} title={x.name} onClick={() => p.onChange(v)}><img src={x.src} width="18" height="18" alt="" /></button>; }}
          </For>
        </Show>
        <Show when={(tab() === "Commonplace" && !builtIn().length) || (tab() === "Emoji" && !emojis().length) || (pack() && !packIcons().length)}>
          <div class="ipk-none faint">No icons match “{q()}”.</div>
        </Show>
      </div>
      <Show when={tab() === "Emoji"}>
        <label class="ipk-own"><span class="faint">Or type any emoji</span>
          <input class="input" style={{ width: "70px" }} maxLength={8} placeholder="🙂" onInput={(e) => e.currentTarget.value.trim() && p.onChange(e.currentTarget.value.trim())} />
        </label>
      </Show>
    </div>
  );
}
