import { ask } from "../components/Dialog";

/** A save failed and the page is about to be left: only an explicit yes throws the typing away. */
export const confirmDiscard = () =>
  ask({ title: "Couldn't save your changes", message: "Leaving now throws away what you typed since the last save.", ok: "Discard changes", danger: true, focusCancel: true });
