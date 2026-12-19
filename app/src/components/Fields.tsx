// Displaying and editing collection field values, one component per type.
import { createResource, createSignal, For, Show, type JSX } from "solid-js";
import { api, type Field } from "../lib/api";
import { asText, imageSrc, isImageUrl, linkTitles, optionColor, showsImage } from "../lib/collections";
import { shortDate } from "../lib/dates";
import { followLink } from "../lib/store";
import { openMenu } from "./ui";
import { G } from "../components/Icon";

export const Pill = (p: { color: string; children: JSX.Element; onClick?: (e: MouseEvent) => void; title?: string }) => (
  <span class="pill-opt" style={{ "--oc": p.color }} onClick={p.onClick} title={p.title}>{p.children}</span>
);

const host = (u: string) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return u; } };

/** Read-only rendering of a value (cards, board, widgets). */
export function FieldValue(p: { field: Field; value: any }) {
  const v = () => p.value;
  const empty = () => v() == null || v() === "" || (Array.isArray(v()) && !v().length);
  return (
    <Show when={!empty() || p.field.type === "checkbox"} fallback={<span class="faint">—</span>}>
      {(() => {
        switch (p.field.type) {
          case "checkbox": return <span>{v() ? "☑" : "☐"}</span>;
          case "select": case "status": return <Pill color={optionColor(p.field, String(v()))}>{String(v())}</Pill>;
          case "multi_select": return <span class="pills"><For each={Array.isArray(v()) ? v() : [v()]}>{(x) => <Pill color={optionColor(p.field, String(x))}>{String(x)}</Pill>}</For></span>;
          case "date": return <span>{/^\d{4}-\d{2}-\d{2}$/.test(String(v())) ? shortDate(String(v())) : String(v())}</span>;
          case "rating": return <span class="stars">{"★".repeat(Number(v()) || 0)}<span class="faint">{"★".repeat(Math.max(0, (p.field.max ?? 5) - (Number(v()) || 0)))}</span></span>;
          case "url": return isImageUrl(v()) && !/^https?:/.test(String(v()))
            ? <img class="thumb" src={imageSrc(String(v()))} alt="" title={String(v())} />
            : <a class="link" onClick={(e) => { e.stopPropagation(); api.open(String(v())); }} title={String(v())}>{host(String(v()))} ↗</a>;
          case "relation": return <span class="pills"><For each={linkTitles(v())}>{(t) => <span class="chip link" onClick={(e) => { e.stopPropagation(); followLink(t); }}><G c="↔" /> {t}</span>}</For></span>;
          case "number": return <span class="num">{String(v())}</span>;
          default: return <span>{asText(v())}</span>;
        }
      })()}
    </Show>
  );
}

/** Editable value. `compact` is for table cells, otherwise the full record panel. */
export function FieldEditor(p: { field: Field; value: any; onChange: (v: any) => void; compact?: boolean }) {
  const f = () => p.field;
  switch (p.field.type) {
    case "text":
    case "url":
      return (
        <span class="fe-row">
          <input class="fe-input" value={p.value ?? ""} placeholder={f().type === "url" ? "https://…" : "Empty"}
            onChange={(e) => p.onChange(e.currentTarget.value.trim() || null)}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
          <Show when={f().type === "url" && p.value && !p.compact}>
            <UrlPreview field={f()} value={p.value} />
          </Show>
        </span>
      );
    case "number":
      return (
        <NumberInput value={p.value} pct={/%/.test(f().name)} onChange={p.onChange}>
          <Show when={/%/.test(f().name) && p.value != null}>
            <span class="fe-bar"><i style={{ width: `${Math.max(0, Math.min(100, Number(p.value) || 0))}%` }} /></span>
          </Show>
        </NumberInput>
      );
    case "date":
      return <DateEditor value={p.value} onChange={p.onChange} compact={p.compact} />;
    case "checkbox":
      return <button class={`fe-check ${p.value ? "on" : ""}`} onClick={() => p.onChange(!p.value)}>{p.value ? "✓" : ""}</button>;
    case "rating":
      return (
        <span class="fe-stars">
          <For each={Array.from({ length: f().max ?? 5 }, (_, i) => i + 1)}>
            {(n) => <button class={(Number(p.value) || 0) >= n ? "on" : ""} onClick={() => p.onChange(Number(p.value) === n ? null : n)} title={`${n}`}><G c="★" /></button>}
          </For>
        </span>
      );
    case "select":
    case "status":
      return p.compact ? (
        <span class="fe-choice" onClick={(e) => openMenu(e, [
          ...(f().options ?? []).map((o) => ({ label: o.value, icon: "●", action: () => p.onChange(o.value) })),
          { sep: true, label: "" },
          { label: "Clear", icon: "✕", action: () => p.onChange(null) },
        ])}>
          <Show when={p.value} fallback={<span class="faint">—</span>}><Pill color={optionColor(f(), p.value)}>{p.value}</Pill></Show>
        </span>
      ) : (
        <span class="pills">
          <For each={f().options ?? []}>
            {(o) => <span class={`pill-opt pick ${p.value === o.value ? "sel" : ""}`} style={{ "--oc": o.color }} onClick={() => p.onChange(p.value === o.value ? null : o.value)}>{o.value}</span>}
          </For>
          <Show when={!(f().options ?? []).length}><span class="faint">No options yet. Add some in the builder.</span></Show>
        </span>
      );
    case "multi_select": {
      const list = (): string[] => (Array.isArray(p.value) ? p.value : p.value ? [p.value] : []).map(String);
      const toggle = (v: string) => p.onChange(list().includes(v) ? list().filter((x) => x !== v) : [...list(), v]);
      return p.compact ? (
        <span class="fe-choice" onClick={(e) => openMenu(e, (f().options ?? []).map((o) => ({ label: o.value, icon: list().includes(o.value) ? "✓" : " ", action: () => toggle(o.value) })))}>
          <Show when={list().length} fallback={<span class="faint">—</span>}>
            <span class="pills"><For each={list()}>{(x) => <Pill color={optionColor(f(), x)}>{x}</Pill>}</For></span>
          </Show>
        </span>
      ) : (
        <span class="pills">
          <For each={f().options ?? []}>
            {(o) => <span class={`pill-opt pick ${list().includes(o.value) ? "sel" : ""}`} style={{ "--oc": o.color }} onClick={() => toggle(o.value)}>{o.value}</span>}
          </For>
        </span>
      );
    }
    case "relation":
      return <RelationEditor field={f()} value={p.value} onChange={p.onChange} compact={p.compact} />;
  }
}

/** Links to other pages, stored as ["[[Title]]", …]. */
function RelationEditor(p: { field: Field; value: any; onChange: (v: any) => void; compact?: boolean }) {
  const [pos, setPos] = createSignal<JSX.CSSProperties>({});
  const [q, setQ] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const titles = () => linkTitles(p.value);
  const allowed = (module: string) => {
    const to = p.field.to ?? "any";
    if (to === "any") return true;
    if (to === "notes") return module === "note";
    if (to === "journal") return module === "journal";
    if (to === "habits") return module === "habit";
    return module === `record:${to}`;
  };
  const [hits] = createResource(() => (open() ? q() : null), async (query) => (await api.linkTargets(query ?? "")).filter((t) => allowed(t.module)).slice(0, 8));
  const add = (key: string) => {
    if (!titles().includes(key)) p.onChange([...titles(), key].map((t) => `[[${t}]]`));
    setQ("");
  };
  const remove = (t: string) => p.onChange(titles().filter((x) => x !== t).map((x) => `[[${x}]]`));
  return (
    <span class="fe-rel">
      <For each={titles()}>{(t) => <span class="chip link"><span onClick={() => followLink(t)}><G c="↔" /> {t}</span><button onClick={() => remove(t)}><G c="✕" /></button></span>}</For>
      <span style={{ position: "relative" }}>
        <input class="tag-input" placeholder="+ link…" value={q()} onInput={(e) => setQ(e.currentTarget.value)}
          onFocus={(e) => {
            // the list is fixed-position so a scrolling table or panel can't clip it
            const r = e.currentTarget.getBoundingClientRect();
            const up = window.innerHeight - r.bottom < 260 && r.top > 260;
            setPos(up ? { left: `${r.left}px`, bottom: `${window.innerHeight - r.top + 4}px` } : { left: `${r.left}px`, top: `${r.bottom + 4}px` });
            setOpen(true);
          }} onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => { if (e.key === "Enter" && hits()?.[0]) add(hits()![0].key); }} />
        <Show when={open() && hits()?.length}>
          <div class="suggest" style={pos()}>
            <For each={hits()}>{(h) => <button onMouseDown={(e) => { e.preventDefault(); add(h.key); }}>{h.label}<small>{h.module.replace("record:", "")}</small></button>}</For>
          </div>
        </Show>
      </span>
    </span>
  );
}

/** Safari's date box shows today's date when empty, which looks like a real
 * value. Show "Set date" until there is one; then the normal date box. */
function DateEditor(p: { value: any; onChange: (v: any) => void; compact?: boolean }) {
  const [editing, setEditing] = createSignal(false);
  return (
    <Show when={p.value || editing()} fallback={
      <button class={p.compact ? "fe-choice faint" : "btn sm ghost"} onClick={() => setEditing(true)}>{p.compact ? "—" : "＋ Set date"}</button>
    }>
      <span class="fe-row">
        <input class="fe-input" type="date" value={p.value ?? ""}
          ref={(el) => editing() && !p.value && queueMicrotask(() => { el.focus(); try { (el as any).showPicker?.(); } catch {} })}
          onChange={(e) => { p.onChange(e.currentTarget.value || null); setEditing(false); }}
          onBlur={() => !p.value && setEditing(false)} />
        <Show when={p.value && !p.compact}><button class="icon-btn" title="Clear" onClick={() => p.onChange(null)}><G c="✕" /></button></Show>
      </span>
    </Show>
  );
}

/** Under a url field: the picture if it is one (or a link in a Cover-like field), else an Open button. */
function UrlPreview(p: { field: Field; value: string }) {
  const [bad, setBad] = createSignal<string | null>(null);
  return (
    <Show when={showsImage(p.field, p.value) && bad() !== p.value} fallback={
      <span class="row" style={{ gap: "6px" }}>
        <button class="btn sm" onClick={() => api.open(p.value)}>Open ↗</button>
        <Show when={bad() === p.value}><small class="faint">Couldn't load this as a picture</small></Show>
      </span>
    }>
      <img class="thumb lg" src={imageSrc(p.value)} alt="" onError={() => setBad(p.value)} />
    </Show>
  );
}

/** A number you can step with − and + (one change per click, however fast) or type into.
 *  Typing is committed after a short pause; Enter or leaving the box commits at once. */
function NumberInput(p: { value: any; pct: boolean; onChange: (v: any) => void; children?: JSX.Element }) {
  let timer: number | undefined;
  let box!: HTMLInputElement;
  const num = () => (p.value === null || p.value === undefined || p.value === "" ? null : Number(p.value));
  const commit = (raw: string) => { clearTimeout(timer); timer = undefined; const n = raw.trim() === "" ? null : Number(raw); if (n === null || !Number.isNaN(n)) p.onChange(n); };
  const step = (d: number) => {
    // from what the box shows now, so a fast run of clicks adds up even before the page catches up
    const cur = box.value.trim() === "" ? 0 : Number(box.value) || 0;
    const next = Math.round((cur + d) * 1e6) / 1e6;
    box.value = String(next);
    commit(box.value);
  };
  return (
    <span class="fe-numwrap" classList={{ pct: p.pct }}>
      <button class="fe-step" tabindex="-1" title="Subtract 1" aria-label="Subtract 1" onMouseDown={(e) => e.preventDefault()} onClick={() => step(-1)}>−</button>
      <input ref={box} class="fe-input num" type="number" value={num() ?? ""} placeholder="Empty"
        onInput={(e) => { clearTimeout(timer); const v = e.currentTarget.value; timer = window.setTimeout(() => commit(v), 350); }}
        onChange={(e) => commit(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
      <button class="fe-step" tabindex="-1" title="Add 1" aria-label="Add 1" onMouseDown={(e) => e.preventDefault()} onClick={() => step(1)}>+</button>
      {p.children}
    </span>
  );
}

/** A field shown on a card or list row. Numbers, dates, text and ticks get their field name in
 *  front ("Episodes watched 10"), because a bare 10 doesn't say what it counts; tags, stars and
 *  links already explain themselves. */
const SELF_EXPLAINING = new Set(["select", "status", "multi_select", "rating", "relation", "url"]);
const isSynopsis = (f: Field) => f.type === "text" && /^(synopsis|summary|description|plot|blurb)$/i.test(f.key) || f.type === "text" && /^(synopsis|summary|description|plot)$/i.test(f.name.trim());
export function CardField(p: { field: Field; value: any }) {
  if (isSynopsis(p.field)) return <p class="cf-syn">{String(p.value)}</p>;
  return (
    <Show when={!SELF_EXPLAINING.has(p.field.type)} fallback={<FieldValue field={p.field} value={p.value} />}>
      <span class="cf"><span class="cf-k">{p.field.name}</span><span class="cf-v"><FieldValue field={p.field} value={p.value} /></span></span>
    </Show>
  );
}
