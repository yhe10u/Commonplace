// Where an open record, note or journal entry appears: beside the list (side), as a centered
// window over it, or full screen. One choice for all of them, remembered per Mac.
import { createEffect, onCleanup, Show } from "solid-js";
import { persistedChoice, persistedFlag } from "./persisted";
import { G } from "../components/Icon";
import { AppWindow, ChevronLeft, ChevronRight, Maximize2, PanelRight, Waypoints } from "lucide-solid";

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
  // the connections drawer: a class on the page lets the right-hand column slide over the overlay
  createEffect(() => document.body.classList.toggle("conn-open", connOpen() && active()));
  onCleanup(() => document.body.classList.remove("conn-open"));
  // an Escape that something inside has already used (a suggestion list, a private toggle) is not for closing
  const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && active() && !document.querySelector(".modal, .ctx")) close(); };
  window.addEventListener("keydown", onEsc);
  onCleanup(() => window.removeEventListener("keydown", onEsc));
  return active;
}

/** Whether the connections (links, graph, related) slide in beside a popup or full-screen page. */
export const [connOpen, setConnOpen] = persistedFlag("cp-conn-open", false);

/** The dimmed layer behind an overlay; clicking it closes. */
export function OverlayBackdrop(p: { show: boolean; onClick: () => void }) {
  return <Show when={p.show}><div class="rp-back" onClick={p.onClick} /></Show>;
}

/** In a popup or full screen the list is out of reach: step to the neighbouring item, and open the connections. */
export function OverlayTools(p: { show: boolean; prev?: () => void; next?: () => void; canPrev?: boolean; canNext?: boolean; prevTitle?: string; nextTitle?: string }) {
  return (
    <Show when={p.show}>
      <span class="ov-tools">
        <Show when={p.prev}><button class="icon-btn" title={p.prevTitle ?? "Previous"} disabled={p.canPrev === false} onClick={p.prev}><ChevronLeft size={15} /></button></Show>
        <Show when={p.next}><button class="icon-btn" title={p.nextTitle ?? "Next"} disabled={p.canNext === false} onClick={p.next}><ChevronRight size={15} /></button></Show>
        <button class={`icon-btn ${connOpen() ? "on" : ""}`} title="Connections: links, graph and related pages" aria-pressed={connOpen()} onClick={() => setConnOpen(!connOpen())}><Waypoints size={15} /></button>
      </span>
    </Show>
  );
}

/** The ✕ in the header of an open item, shown only while it floats over the list. */
export function OverlayClose(p: { show: boolean; onClick: () => void }) {
  return <Show when={p.show}><button class="icon-btn ov-close" title="Close (Esc)" onClick={p.onClick}><G c="✕" /></button></Show>;
}

/** Extra classes for a page's editor column: floating while open, or hidden while idle if `hideIdle`. */
export const overlayClass = (active: boolean, hideIdle = false) =>
  openMode() === "side" ? "" : active ? `ov ov-${openMode()}` : hideIdle ? "ov-off" : "";
