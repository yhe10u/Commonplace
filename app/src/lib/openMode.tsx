// Where an open record, note or journal entry appears: beside the list (side), as a centered
// window over it, or full screen. One choice for all of them, remembered per Mac.
import { persistedChoice } from "./persisted";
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
