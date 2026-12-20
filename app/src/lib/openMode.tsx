// Where an open record, note or journal entry appears: beside the list (side), as a centered
// window over it, or full screen. One choice for all of them, remembered per Mac.
import { onCleanup, Show } from "solid-js";
import { persistedChoice } from "./persisted";
import { G } from "../components/Icon";
import { AppWindow, Maximize2, PanelRight } from "lucide-solid";

export type OpenMode = "side" | "center" | "full";
export const [openMode, setOpenMode] = persistedChoice<OpenMode>("cp-open-mode", ["side", "center", "full"], "side");

/** The three-button switch shown in the header of whatever is open. */
export function OpenModeSwitch() {
  return (
    <span class="seg sm rp-modes" title="Where things open">
      <button class={openMode() === "side" ? "on" : ""} title="Beside the list" onClick={() => setOpenMode("side")}><PanelRight size={14} /></button>
      <button class={openMode() === "center" ? "on" : ""} title="Centered window" onClick={() => setOpenMode("center")}><AppWindow size={14} /></button>
      <button class={openMode() === "full" ? "on" : ""} title="Full screen" onClick={() => setOpenMode("full")}><Maximize2 size={14} /></button>
    </span>
  );
}

// ---------- the overlay a page opens its item in (centered window or full screen) ----------

/** For a page that opens an item over its list. Returns whether the overlay is showing (a mode other
 *  than "side" and something open), and closes it on Esc, unless a dialog or menu is on top. */
export function useOverlay(isOpen: () => boolean, close: () => void) {
  const active = () => openMode() !== "side" && isOpen();
  const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape" && active() && !document.querySelector(".modal, .ctx")) close(); };
  window.addEventListener("keydown", onEsc);
  onCleanup(() => window.removeEventListener("keydown", onEsc));
  return active;
}

/** The dimmed layer behind an overlay; clicking it closes. */
export function OverlayBackdrop(p: { show: boolean; onClick: () => void }) {
  return <Show when={p.show}><div class="rp-back" onClick={p.onClick} /></Show>;
}

/** The ✕ in the header of an open item, shown only while it floats over the list. */
export function OverlayClose(p: { show: boolean; onClick: () => void }) {
  return <Show when={p.show}><button class="icon-btn" title="Close (Esc)" onClick={p.onClick}><G c="✕" /></button></Show>;
}

/** Extra classes for a page's editor column: floating while open, or hidden while idle if `hideIdle`. */
export const overlayClass = (active: boolean, hideIdle = false) =>
  openMode() === "side" ? "" : active ? `ov ov-${openMode()}` : hideIdle ? "ov-off" : "";
