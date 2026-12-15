// UI sounds: clips from UI SFX (code MIT, sounds CC0; github.com/romainsimon/uisfx),
// the "minimal" pack, bundled in public/sounds. Off unless turned on in Settings.
import { createSignal } from "solid-js";

export type Sfx = "check" | "uncheck" | "success" | "delete" | "open" | "close" | "copy" | "streak" | "error" | "drop" | "toggle-on";
export const [soundOn, setSoundOnSignal] = createSignal(localStorage.getItem("ltms-sound") === "on");
export const setSoundOn = (on: boolean) => {
  localStorage.setItem("ltms-sound", on ? "on" : "off");
  setSoundOnSignal(on);
  if (on) sfx("toggle-on");
};
const cache = new Map<Sfx, HTMLAudioElement>();
export const sfx = (name: Sfx) => {
  if (!soundOn()) return;
  try {
    let a = cache.get(name);
    if (!a) { a = new Audio(`/sounds/${name}.mp3`); a.volume = 0.35; cache.set(name, a); }
    a.currentTime = 0;
    a.play().catch(() => {});
  } catch {}
};
