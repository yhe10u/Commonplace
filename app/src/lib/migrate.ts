// One-time upgrades from the app's working name, run before anything reads
// saved preferences. Earlier versions saved preferences as "ltms-…" and named
// icons "ltms:<name>"; both now use "cp-" / "cp:". This is the one front-end
// file that still spells the old name.
const OLD_KEY = "ltms-", NEW_KEY = "cp-";
const OLD_ICON = "ltms:", NEW_ICON = "cp:";

try {
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith(OLD_KEY)) continue;
    const nk = NEW_KEY + k.slice(OLD_KEY.length);
    if (localStorage.getItem(nk) === null) localStorage.setItem(nk, localStorage.getItem(k)!);
    localStorage.removeItem(k);
  }
  // the icon style called the built-in set by its old name
  if (localStorage.getItem("cp-iconstyle") === "ltms") localStorage.setItem("cp-iconstyle", "cp");
} catch {}

/** An icon value from older data, in today's spelling. */
export const currentIcon = (v: string) => (v.startsWith(OLD_ICON) ? NEW_ICON + v.slice(OLD_ICON.length) : v);
