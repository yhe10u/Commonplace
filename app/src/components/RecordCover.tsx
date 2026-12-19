import { createSignal, Show } from "solid-js";
import { type Field } from "../lib/api";
import { imageSrc, showsImage } from "../lib/collections";
import { toast } from "../lib/store";
import { G } from "./Icon";

/** The cover at the top of a record: a picture from a link you paste, with Change and Remove. */
export function RecordCover(p: { field: Field; value: any; color?: string; onChange: (v: string | null) => void }) {
  const [bad, setBad] = createSignal<string | null>(null);
  const has = () => typeof p.value === "string" && p.value.trim() !== "";
  const pick = async () => {
    const { askText } = await import("../components/Dialog");
    const v = (await askText({ title: has() ? `Change ${p.field.name.toLowerCase()}` : `Add a ${p.field.name.toLowerCase()}`, message: "Paste the image's link address (right-click an image on the web → Copy Image Address).", placeholder: "https://…", value: has() ? p.value : "", ok: "Use this picture" }))?.trim();
    if (v === undefined || v === null) return;
    if (v && !/^https?:\/\//i.test(v) && v.includes("://")) return toast("Use a web address that starts with https://");
    setBad(null);
    p.onChange(v || null);
  };
  return (
    <Show when={has()} fallback={<button class="rp-cover-add" onClick={pick}><G c="＋" /> Add {p.field.name.toLowerCase()} from a link</button>}>
      <div class="rp-cover" style={{ "--c": p.color || "var(--accent)" }}>
        <Show when={bad() !== p.value && showsImage({ ...p.field, key: p.field.key, name: "cover", type: "url" } as Field, p.value)} fallback={<div class="rp-cover-bad faint">Couldn't load that picture. Check the link, or change it.</div>}>
          <img src={imageSrc(p.value)} alt="" onError={() => setBad(p.value)} />
        </Show>
        <div class="rp-cover-acts">
          <button class="btn sm" onClick={pick}>Change</button>
          <button class="btn sm" onClick={() => p.onChange(null)}>Remove</button>
        </div>
      </div>
    </Show>
  );
}
