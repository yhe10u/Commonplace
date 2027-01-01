// Reader view: a page shown as clean rendered text. Double-click (or press
// Write) to go back to editing. Links work: [[page links]] open the page,
// web links open in the browser, ![[embeds]] show the embedded text.
import { bulletStyle } from "../lib/bullets";
import { createEffect, createMemo, on, onCleanup, Show } from "solid-js";
import { mountPrivate } from "./PrivateBlock";
import { api } from "../lib/api";
import { readingStats, renderMarkdown } from "../lib/reader";
import { readerOn, readerSize, setReaderOn, setReaderSize, type ReaderSize } from "../lib/store";

export interface ReaderApi { reveal: (anchor: string) => boolean }

/** Write | Read switch, with text size while reading. */
export function ReadToggle(p: { class?: string }) {
  return (
    <span class={`rd-toggle ${p.class ?? ""}`}>
      <span class="seg sm">
        <button class={readerOn() ? "" : "on"} onClick={() => setReaderOn(false)} title="Edit this page">Write</button>
        <button class={readerOn() ? "on" : ""} onClick={() => setReaderOn(true)} title="Read this page (⌥⌘R)">Read</button>
      </span>
      <Show when={readerOn()}>
        <span class="seg sm rd-size" title="Text size">
          {(["sm", "md", "lg"] as ReaderSize[]).map((s, i) => <button class={readerSize() === s ? "on" : ""} style={{ "font-size": `${11 + i * 2}px` }} onClick={() => setReaderSize(s)}>A</button>)}
        </span>
      </Show>
    </span>
  );
}

export default function Reader(p: { value: string; onFollow: (target: string) => void; onEdit: () => void; ref?: (a: ReaderApi) => void; empty?: string }) {
  let box!: HTMLDivElement;
  const html = createMemo(() => renderMarkdown(p.value));
  const stats = createMemo(() => readingStats(p.value));

  const fillEmbeds = async () => {
    if (!box) return;
    for (const el of box.querySelectorAll<HTMLElement>(".rd-embed")) {
      const body = el.querySelector<HTMLElement>(".rd-embed-b")!;
      try {
        const r = await api.pagePart(el.dataset.t ?? "");
        if (r.found) { body.classList.remove("faint"); body.innerHTML = renderMarkdown(r.text, { embeds: false }); el.dataset.path = r.path; el.dataset.module = r.module; }
        else body.textContent = "That page or paragraph isn't here anymore.";
      } catch { body.textContent = "Couldn't load this."; }
    }
  };
  let mounted: (() => void)[] = [];
  const unmount = () => { mounted.forEach((d) => d()); mounted = []; };
  const fillPrivate = () => {
    for (const el of box.querySelectorAll<HTMLElement>(".rd-private")) mounted.push(mountPrivate(el, { title: el.dataset.title ?? "", sealed: el.dataset.sealed ?? "" }));
  };
  createEffect(on(html, (h) => { if (!box) return; unmount(); box.innerHTML = h; fillPrivate(); void fillEmbeds(); }));
  onCleanup(unmount);

  const reveal = (anchor: string) => {
    const a = anchor.replace(/^[#^]/, "");
    const el = box?.querySelector<HTMLElement>(anchor.startsWith("^") ? `#b-${CSS.escape(a)}` : `#h-${CSS.escape(a.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, ""))}`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
    return !!el;
  };
  p.ref?.({ reveal });

  const click = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    const wl = t.closest<HTMLElement>("a.wl");
    if (wl) { e.preventDefault(); p.onFollow(wl.dataset.t ?? ""); return; }
    const fn = t.closest<HTMLElement>("a[data-fn]");
    if (fn) { box.querySelector(`#fn-${CSS.escape(fn.dataset.fn!)}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    const back = t.closest<HTMLElement>("a[data-fnr]");
    if (back) { box.querySelector(`#fnr-${CSS.escape(back.dataset.fnr!)}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    const a = t.closest<HTMLAnchorElement>("a[href]");
    if (a) { e.preventDefault(); void api.open(a.getAttribute("href")!); return; }
    const head = t.closest<HTMLElement>(".rd-embed-h");
    if (head) p.onFollow(head.parentElement?.dataset.t ?? "");
  };
  const dbl = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest("a, .rd-embed, .rd-private, summary")) p.onEdit(); };

  return (
    <article class={`reader rd-${readerSize()} bs-${bulletStyle()}`} onClick={click} onDblClick={dbl}>
      <Show when={p.value.trim()} fallback={<p class="rd-empty faint">{p.empty ?? "Nothing written yet."} Press Write, or double-click, to start.</p>}>
        <div ref={box} class="rd-body" />
        <div class="rd-meta faint">{stats().words} words — {stats().minutes} min read</div>
      </Show>
    </article>
  );
}
