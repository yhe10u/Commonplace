// The quiet line under a page title: numbers, not sentences.
// <Counts items={[[4, "entry|entries"], [423, "words"], "Week 51"]} />  →  4 entries · 423 words · Week 51
import { For, type JSX } from "solid-js";

type Item = readonly [number | string, string] | string | null | false | undefined;

/** "entry|entries" picks by the number; a label with no bar is used as it is. */
const label = (n: number | string, l: string) => {
  const [one, many] = l.split("|");
  return many === undefined ? one : Number(String(n).replace(/,/g, "")) === 1 ? one : many;
};

export function Counts(p: { items: Item[]; title?: string; class?: string }): JSX.Element {
  const shown = () => p.items.filter(Boolean) as Exclude<Item, null | false | undefined>[];
  return (
    <div class={`counts ${p.class ?? ""}`} title={p.title}>
      <For each={shown()}>
        {(it, i) => (
          <>
            {i() > 0 && <i aria-hidden="true">·</i>}
            {typeof it === "string" ? <span>{it}</span> : <span><b>{typeof it[0] === "number" ? it[0].toLocaleString() : it[0]}</b> {label(it[0], it[1])}</span>}
          </>
        )}
      </For>
    </div>
  );
}
