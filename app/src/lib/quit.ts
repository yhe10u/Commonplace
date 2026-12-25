// Cmd+Q and the menu-bar Quit arrive here (see desktop::request_quit): save what's typed,
// ask about what can't be saved, and only then quit.
import { api, failures, settled } from "./api";
import { ask, prompting } from "../components/Dialog";
import { typedForm } from "../components/ui";
import { commitFocused, mayLeave } from "./store";

let busy = false;

// boxes that only Enter or a button saves: data-unsent holds what each one started with
const unsent = () => [...document.querySelectorAll<HTMLInputElement>("input[data-unsent]")].some((i) => i.value.trim() !== i.dataset.unsent);

export async function quit() {
  void api.quitSeen(); // answer at once, every time: an unanswered request quits by itself
  if (busy) return void api.quitShow(); // already asking
  busy = true;
  // quick saves quit without the window flashing up; a question or a slow drive brings it forward
  const show = window.setTimeout(() => void api.quitShow(), 250);
  try {
    // asking our own question would throw away a text prompt: leave it to be answered first
    if (prompting() && typedForm()) return void api.quitShow();
    const failed = failures();
    commitFocused(); // a box that saves when you leave it saves now
    // asked first: saying no must leave everything as it was
    if ((typedForm() || unsent()) && !(await ask({ title: "Quit without saving?", message: "What you typed hasn't been saved.", ok: "Quit", danger: true, focusCancel: true }))) return;
    if (!(await mayLeave())) return;
    if (!(await settled(failed)) && !(await ask({ title: "Couldn't save your changes", message: "Quitting now may lose what you last changed.", ok: "Quit anyway", danger: true, focusCancel: true }))) return;
    await api.quitNow();
  } finally {
    clearTimeout(show);
    busy = false;
  }
}
