// In-app confirm and text-input dialogs. The macOS web view used by Tauri does
// not implement window.confirm / window.prompt (they silently return false/null),
// so every question the app asks goes through here instead.
import { createSignal, Show } from "solid-js";
import { Modal } from "./ui";

interface Ask {
  title: string;
  message?: string;
  ok?: string;
  danger?: boolean;
  input?: { value: string; placeholder?: string };
  resolve: (v: string | boolean | null) => void;
}
const [current, setCurrent] = createSignal<Ask | null>(null);

/** Ask a yes/no question. Resolves true for OK. */
export const ask = (o: { title: string; message?: string; ok?: string; danger?: boolean }) =>
  new Promise<boolean>((resolve) => setCurrent({ ...o, resolve: (v) => resolve(v === true) }));

/** Ask for a line of text. Resolves null on cancel. */
export const askText = (o: { title: string; message?: string; ok?: string; value?: string; placeholder?: string }) =>
  new Promise<string | null>((resolve) =>
    setCurrent({ ...o, input: { value: o.value ?? "", placeholder: o.placeholder }, resolve: (v) => resolve(typeof v === "string" ? v : null) }),
  );

export function DialogHost() {
  const [text, setText] = createSignal("");
  const finish = (v: string | boolean | null) => {
    const c = current();
    setCurrent(null);
    c?.resolve(v);
  };
  return (
    <Show when={current()}>
      {(c) => {
        setText(c().input?.value ?? "");
        const submit = () => finish(c().input ? (text().trim() ? text().trim() : null) : true);
        return (
          <Modal title={c().title} onClose={() => finish(c().input ? null : false)} width={440}>
            <Show when={c().message}><p class="muted" style={{ "white-space": "pre-line", "line-height": 1.55, "margin-bottom": "12px" }}>{c().message}</p></Show>
            <Show when={c().input}>
              <input
                class="input"
                ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })}
                value={text()}
                placeholder={c().input!.placeholder}
                onInput={(e) => setText(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && submit()}
              />
            </Show>
            <div class="foot">
              <button class="btn spacer" onClick={() => finish(c().input ? null : false)}>Cancel</button>
              <button
                class={`btn ${c().danger ? "" : "pri"}`}
                style={c().danger ? { background: "var(--rose)", color: "#fff", "border-color": "var(--rose)" } : undefined}
                ref={(el) => !c().input && queueMicrotask(() => el.focus())}
                onClick={submit}
              >{c().ok ?? "OK"}</button>
            </div>
          </Modal>
        );
      }}
    </Show>
  );
}
