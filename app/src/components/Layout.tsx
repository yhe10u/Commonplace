// Three-column pages (Journal, Notes): column widths you drag, and widgets you
// can hide. Each page keeps its own choices in localStorage.
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { G } from "./Icon";

export type Widget = { id: string; label: string; side: "left" | "right" };
type Cols = { left: number; right: number };

export function makeLayout(key: string, widgets: readonly Widget[], defaults: Cols) {
  const read = (): Cols => { try { return { ...defaults, ...JSON.parse(localStorage.getItem(`ltms-${key}-cols`) ?? "{}") }; } catch { return defaults; } };
  const [cols, setCols] = createSignal(read());
  const [hidden, setHidden] = createSignal<Set<string>>(new Set(JSON.parse(localStorage.getItem(`ltms-${key}-hidden`) ?? "[]")));
  const shown = (id: string) => !hidden().has(id);
  const toggle = (id: string) => {
    const h = new Set(hidden());
    h.has(id) ? h.delete(id) : h.add(id);
    setHidden(h);
    localStorage.setItem(`ltms-${key}-hidden`, JSON.stringify([...h]));
  };
  const saveCols = (c: Cols) => { setCols(c); localStorage.setItem(`ltms-${key}-cols`, JSON.stringify(c)); };
  const showSide = (side: "left" | "right") => widgets.some((w) => w.side === side && shown(w.id));
  const resize = (side: "left" | "right") => (e: PointerEvent) => {
    e.preventDefault();
    const start = e.clientX;
    const from = cols()[side];
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    el.classList.add("on");
    document.body.style.cursor = "col-resize";
    const move = (m: PointerEvent) => {
      const dx = (m.clientX - start) * (side === "left" ? 1 : -1);
      const w = Math.round(Math.min(side === "left" ? 440 : 480, Math.max(side === "left" ? 180 : 220, from + dx)));
      setCols({ ...cols(), [side]: w });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.classList.remove("on");
      document.body.style.cursor = "";
      saveCols(cols());
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  /** Class and column widths for the `.jwrap` grid. */
  const wrap = () => ({
    class: `jwrap ${showSide("left") ? "" : "no-left"} ${showSide("right") ? "" : "no-right"}`,
    style: { "--jl": `${cols().left}px`, "--jr": `${cols().right}px` },
  });
  const Handle = (p: { side: "left" | "right" }) => (
    <div class={`jresize ${p.side === "left" ? "jl-h" : "jr-h"}`} title="Drag to resize. Double-click to reset."
      onPointerDown={resize(p.side)} onDblClick={() => saveCols({ ...cols(), [p.side]: defaults[p.side] })} />
  );
  /** The "Layout" button and its popover. */
  const Menu = () => {
    const [open, setOpen] = createSignal(false);
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".jlayout")) setOpen(false); };
    onMount(() => window.addEventListener("mousedown", close));
    onCleanup(() => window.removeEventListener("mousedown", close));
    return (
      <div class="jlayout">
        <button class={`btn ${open() ? "on" : ""}`} title="Choose what shows on this page" onClick={() => setOpen(!open())}><G c="▥" /> Layout</button>
        <Show when={open()}>
          <div class="jlayout-pop">
            <div class="jlayout-h">Show</div>
            <For each={widgets}>
              {(w) => (
                <label class="jlayout-row">
                  <input type="checkbox" checked={shown(w.id)} onChange={() => toggle(w.id)} />
                  <span>{w.label}</span>
                  <span class="faint">{w.side}</span>
                </label>
              )}
            </For>
            <hr />
            <button class="btn ghost sm" onClick={() => saveCols({ ...defaults })}>Reset column widths</button>
            <div class="faint jlayout-tip">Drag the lines between the columns to resize them.</div>
          </div>
        </Show>
      </div>
    );
  };
  return { cols, shown, showSide, wrap, Handle, Menu };
}
