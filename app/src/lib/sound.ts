// UI sounds: clips from UI SFX (code MIT, sounds CC0; github.com/romainsimon/uisfx),
// the "minimal" pack, bundled in public/sounds. Off unless turned on in Settings.
import { persistedFlag } from "./persisted";

export type Sfx = "check" | "uncheck" | "success" | "delete" | "open" | "close" | "copy" | "streak" | "error" | "drop" | "toggle-on";
export const [soundOn, setSoundOnSignal] = persistedFlag("cp-sound", false);
export const setSoundOn = (on: boolean) => {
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
