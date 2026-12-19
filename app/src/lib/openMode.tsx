// Where an open record, note or journal entry appears: beside the list (side), as a centered
// window over it, or full screen. One choice for all of them, remembered per Mac.
import { createSignal } from "solid-js";
import { AppWindow, Maximize2, PanelRight } from "lucide-solid";

export type OpenMode = "side" | "center" | "full";
const KEY = "cp-open-mode";
const read = (): OpenMode => { const v = localStorage.getItem(KEY); return v === "center" || v === "full" ? v : "side"; };
const [mode, setMode] = createSignal<OpenMode>(read());
export const openMode = mode;
export const setOpenMode = (m: OpenMode) => { localStorage.setItem(KEY, m); setMode(m); };

/** The three-button switch shown in the header of whatever is open. */
export function OpenModeSwitch() {
  return (
    <span class="seg sm rp-modes" title="Where things open">
      <button class={mode() === "side" ? "on" : ""} title="Beside the list" onClick={() => setOpenMode("side")}><PanelRight size={14} /></button>
      <button class={mode() === "center" ? "on" : ""} title="Centered window" onClick={() => setOpenMode("center")}><AppWindow size={14} /></button>
      <button class={mode() === "full" ? "on" : ""} title="Full screen" onClick={() => setOpenMode("full")}><Maximize2 size={14} /></button>
    </span>
  );
}
