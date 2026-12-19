/* @refresh reload */
// first: upgrade saved preferences from older versions before anything reads them
import "./lib/migrate";
import { render } from "solid-js/web";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "solid-sonner/styles.css";
import "./styles.css";
import "./themes.css";
import App from "./App";
import CaptureWindow from "./views/CaptureWindow";

// The same page serves the main window and the small quick-capture window.
const root = document.getElementById("root") as HTMLElement;
if (getCurrentWindow().label === "capture") {
  document.body.classList.add("capture-body");
  render(() => <CaptureWindow />, root);
} else {
  render(() => <App />, root);
}
