// Tab and Shift-Tab in plain text boxes (template text, habit notes, quick
// capture…): indent with a tab instead of jumping to the next control.
export function tabIndent(e: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
  if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  const el = e.currentTarget;
  const { selectionStart: a, selectionEnd: b, value } = el;
  const lineStart = value.lastIndexOf("\n", a - 1) + 1;
  if (a === b && !e.shiftKey) {
    // a plain tab where the cursor is (undo-able, fires input)
    document.execCommand("insertText", false, "\t");
    return;
  }
  // indent or outdent every selected line
  const block = value.slice(lineStart, b);
  const lines = block.split("\n");
  const out = lines.map((l) => (e.shiftKey ? l.replace(/^(\t| {1,4})/, "") : "\t" + l)).join("\n");
  el.setSelectionRange(lineStart, b);
  document.execCommand("insertText", false, out);
  el.setSelectionRange(lineStart, lineStart + out.length);
}
