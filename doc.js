// Reading pages: the headline draws itself.
(() => {
  if (!document.documentElement.classList.contains("js")) return;
  window.CP_READY = true;
  const { animate, createDrawable, stagger } = window.anime, paths = document.querySelectorAll("h1 path");
  if (paths.length && !matchMedia("(prefers-reduced-motion: reduce)").matches) animate(createDrawable(paths), { draw: ["0 0", "0 1"], duration: 1000, delay: stagger(40, { start: 150 }), ease: "inOut(3)" });
})();
