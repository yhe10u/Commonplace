import { sfx } from "./sound";
// Drag and drop built on pointer events. HTML5 drag-and-drop is unreliable in
// the macOS web view Tauri uses, so cards and tiles use this instead.
//
// Drop targets are elements with a `data-drop` attribute. A press that moves
// less than a few pixels stays a normal click.

export interface DragOptions {
  /** Called with the `data-drop` value under the pointer while dragging (null when none). */
  onOver?: (target: string | null) => void;
  /** Called on release over a target. */
  onDrop: (target: string) => void;
  threshold?: number;
}

export function startPointerDrag(e: PointerEvent, opts: DragOptions) {
  if (e.button !== 0) return;
  const source = e.currentTarget as HTMLElement;
  const startX = e.clientX, startY = e.clientY;
  const threshold = opts.threshold ?? 5;
  let ghost: HTMLElement | null = null;
  let offsetX = 0, offsetY = 0;
  let over: string | null = null;

  const targetAt = (x: number, y: number) =>
    (document.elementFromPoint(x, y)?.closest("[data-drop]") as HTMLElement | null)?.dataset.drop ?? null;

  const move = (ev: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < threshold) return;
      // start dragging: a floating copy follows the pointer
      const r = source.getBoundingClientRect();
      offsetX = startX - r.left;
      offsetY = startY - r.top;
      ghost = source.cloneNode(true) as HTMLElement;
      Object.assign(ghost.style, {
        position: "fixed", left: "0", top: "0", width: `${r.width}px`, pointerEvents: "none", zIndex: "100",
        opacity: "0.9", transform: "rotate(1.5deg)", boxShadow: "var(--shadow)",
      });
      document.body.appendChild(ghost);
      source.classList.add("drag-src");
      document.body.classList.add("dragging-any");
    }
    ghost.style.translate = `${ev.clientX - offsetX}px ${ev.clientY - offsetY}px`;
    const t = targetAt(ev.clientX, ev.clientY);
    if (t !== over) {
      over = t;
      opts.onOver?.(t);
    }
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (!ghost) return; // it was a click
    ghost.remove();
    source.classList.remove("drag-src");
    document.body.classList.remove("dragging-any");
    opts.onOver?.(null);
    if (targetAt(ev.clientX, ev.clientY)) sfx("drop");
    // Swallow the click the browser may send with this release, so the card
    // doesn't also open. Only for this moment: if no click comes (it usually
    // doesn't when the pointer ended over another element), the next real
    // click must not be eaten.
    const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    const t = targetAt(ev.clientX, ev.clientY);
    if (t) opts.onDrop(t);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
