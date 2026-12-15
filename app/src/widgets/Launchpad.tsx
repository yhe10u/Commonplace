// Launchpad: tiles that open websites, apps or files, and folders that nest
// to any depth. Right-click a tile to edit it; drag a tile onto a folder to move it in.
import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { api, type AppEntry, type Tile, type TileIcon } from "../lib/api";
import { fail, toast } from "../lib/store";
import { Modal, openMenu } from "../components/ui";
import { startPointerDrag } from "../lib/drag";
import { type WidgetProps } from "./basic";
import { G } from "../components/Icon";

const COLORS = ["#d4473a", "#e8a25c", "#e2b93b", "#5cae6d", "#2a9d8f", "#3b7ae0", "#7c5bd6", "#c94f9a", "#2b3137", "#8a8a8a"];
const uid = () => Math.random().toString(36).slice(2, 9);

// ---------- tree helpers ----------
const findFolder = (tiles: Tile[], path: string[]): Tile[] => {
  let list = tiles;
  for (const id of path) list = list.find((t) => t.id === id)?.children ?? [];
  return list;
};
const mapTree = (tiles: Tile[], fn: (list: Tile[], parentId: string | null) => Tile[], parent: string | null = null): Tile[] =>
  fn(tiles, parent).map((t) => (t.kind === "folder" ? { ...t, children: mapTree(t.children ?? [], fn, t.id) } : t));
const findTile = (tiles: Tile[], id: string): Tile | undefined => {
  for (const t of tiles) {
    if (t.id === id) return t;
    const inner = t.children && findTile(t.children, id);
    if (inner) return inner;
  }
};
const contains = (t: Tile, id: string): boolean => t.id === id || !!t.children?.some((c) => contains(c, id));

export function Launchpad(p: WidgetProps) {
  const tiles = (): Tile[] => p.widget.config.tiles ?? [];
  const save = (next: Tile[]) => p.update({ ...p.widget.config, tiles: next });
  const [path, setPath] = createSignal<string[] | null>(null); // open folder path
  const [editing, setEditing] = createSignal<{ tile: Tile | null; parent: string[] } | null>(null);
  const [drag, setDrag] = createSignal<string | null>(null);
  const [over, setOver] = createSignal<string | null>(null);

  const remove = (id: string) => save(mapTree(tiles(), (l) => l.filter((t) => t.id !== id)));
  const upsert = (tile: Tile, parent: string[]) => {
    const exists = !!findTile(tiles(), tile.id);
    if (exists) return save(mapTree(tiles(), (l) => l.map((t) => (t.id === tile.id ? { ...tile, children: t.children ?? tile.children } : t))));
    if (!parent.length) return save([...tiles(), tile]);
    const pid = parent[parent.length - 1];
    save(mapTree(tiles(), (l, parentId) => (parentId === pid ? [...l, tile] : l)));
  };
  /** Move `id` into folder `folderId` (null = top level) or before sibling `beforeId`. */
  const move = (id: string, target: { folder?: string | null; before?: string }) => {
    const t = findTile(tiles(), id);
    if (!t) return;
    if (target.folder && contains(t, target.folder)) return toast("A folder can't go inside itself");
    let next = mapTree(tiles(), (l) => l.filter((x) => x.id !== id));
    if (target.before) {
      const insertBefore = (l: Tile[]) => {
        const i = l.findIndex((x) => x.id === target.before);
        return i < 0 ? l : [...l.slice(0, i), t, ...l.slice(i)];
      };
      next = mapTree(next, (l) => insertBefore(l));
    } else if (target.folder) {
      next = mapTree(next, (l, parentId) => (parentId === target.folder ? [...l, t] : l));
    } else {
      next = [...next, t];
    }
    save(next);
  };

  const open = (t: Tile, parent: string[]) => {
    // a click right after a drag is swallowed by startPointerDrag
    if (t.kind === "folder") return setPath([...parent, t.id]);
    if (t.target) api.open(t.target).catch(fail);
  };

  const menu = (e: MouseEvent, t: Tile, parent: string[]) =>
    openMenu(e, [
      { label: t.kind === "folder" ? "Open folder" : "Open", icon: "↗", action: () => open(t, parent) },
      { label: "Edit…", icon: "✎", action: () => setEditing({ tile: t, parent }) },
      ...(parent.length ? [{ label: "Move out of folder", icon: "↰", action: () => move(t.id, { folder: parent.length > 1 ? parent[parent.length - 2] : null }) }] : []),
      ...(t.kind === "link" && t.target ? [{ label: "Copy link", icon: "⧉", action: () => navigator.clipboard.writeText(t.target!) }] : []),
      { sep: true, label: "" },
      { label: "Delete", icon: "🗑", danger: true, action: () => remove(t.id) },
    ]);

  const grid = (list: Tile[], parent: string[]) => (
    <div class="tiles">
      <For each={list}>
        {(t) => (
          <div
            role="button"
            tabindex="0"
            class="tile"
            classList={{ drop: over() === `tile:${t.id}` && t.kind === "folder" && drag() !== t.id, "drop-before": over() === `tile:${t.id}` && t.kind !== "folder" && drag() !== t.id }}
            data-drop={`tile:${t.id}`}
            onPointerDown={(e) => {
              if (p.editing) return;
              setDrag(t.id);
              startPointerDrag(e, {
                onOver: setOver,
                onDrop: (target) => {
                  setDrag(null);
                  const [kind, id] = target.split(":");
                  if (kind === "crumb") return move(t.id, { folder: id === "root" ? null : id });
                  if (id === t.id) return;
                  const dest = findTile(tiles(), id);
                  move(t.id, dest?.kind === "folder" ? { folder: id } : { before: id });
                },
              });
              window.addEventListener("pointerup", () => setTimeout(() => setDrag(null)), { once: true });
            }}
            onClick={() => open(t, parent)}
            onContextMenu={(e) => menu(e, t, parent)}
            title={t.target ?? t.name}
          >
            <TileIconView tile={t} />
            <span class="lbl">{t.name}</span>
            <Show when={t.kind === "app"}><span class="badge">app</span></Show>
          </div>
        )}
      </For>
      <div role="button" tabindex="0" class="tile add" onClick={() => setEditing({ tile: null, parent })} title="Add a link, app or folder">
        <div class="ico"><G c="＋" /></div><span class="lbl">Add</span>
      </div>
    </div>
  );

  const crumbs = createMemo(() => {
    const ps = path() ?? [];
    return ps.map((id, i) => ({ id, name: findTile(tiles(), id)?.name ?? "?", path: ps.slice(0, i + 1) }));
  });

  return (
    <>
      <div class="w-h"><span class="t"><G c="⌘" /> {p.widget.config.title || "Launchpad"}</span><span class="more">right-click to edit</span></div>
      <div class="w-body">{grid(tiles(), [])}</div>

      <Show when={path()}>
        <Modal class="folder-modal" title={<><G c="📁" /> {crumbs()[crumbs().length - 1]?.name}</>} onClose={() => setPath(null)}>
          <div class="crumb">
            <a onClick={() => setPath(null)} data-drop="crumb:root" classList={{ "crumb-over": over() === "crumb:root" }}><G c="⌂" /> {p.widget.config.title || "Launchpad"}</a>
            <For each={crumbs()}>
              {(c, i) => (
                <>
                  <span><G c="›" /></span>
                  {i() === crumbs().length - 1 ? <b>{c.name}</b> : (
                    <a onClick={() => setPath(c.path)} data-drop={`crumb:${c.id}`} classList={{ "crumb-over": over() === `crumb:${c.id}` }}>{c.name}</a>
                  )}
                </>
              )}
            </For>
          </div>
          {grid(findFolder(tiles(), path()!), path()!)}
          <p class="faint" style={{ "font-size": "11.5px", "margin-top": "12px" }}>Drag a tile onto a folder to move it in, or onto a name above to move it up.</p>
        </Modal>
      </Show>

      <Show when={editing()}>
        {(ed) => (
          <TileEditor
            tile={ed().tile}
            onClose={() => setEditing(null)}
            onSave={(t) => { upsert(t, ed().parent); setEditing(null); }}
          />
        )}
      </Show>
    </>
  );
}

// ---------- icons ----------
const host = (url?: string) => {
  try { return new URL(url!.includes("://") ? url! : `https://${url}`).host; } catch { return ""; }
};
const appIconCache = new Map<string, Promise<string | null>>();
const getAppIcon = (path: string) => {
  if (!appIconCache.has(path)) appIconCache.set(path, api.appIcon(path).catch(() => null));
  return appIconCache.get(path)!;
};

export function TileIconView(p: { tile: Tile }) {
  const icon = (): TileIcon => p.tile.icon ?? { type: "auto" };
  const [appImg] = createResource(
    () => (p.tile.kind === "app" && icon().type === "auto" ? p.tile.target : undefined),
    (path) => getAppIcon(path!),
  );
  const [favFailed, setFavFailed] = createSignal(false);
  const letter = () => (icon().value || p.tile.name.slice(0, 1) || "?").slice(0, 3);
  const color = () => icon().color || COLORS[(p.tile.name.charCodeAt(0) || 0) % COLORS.length];

  if (p.tile.kind === "folder") {
    const kids = () => (p.tile.children ?? []).slice(0, 4);
    return (
      <div class="ico folder">
        <For each={[0, 1, 2, 3]}>
          {(i) => <i style={{ background: kids()[i] ? kids()[i].icon?.color || (kids()[i].kind === "folder" ? "var(--line2)" : COLORS[(kids()[i].name.charCodeAt(0) || 0) % COLORS.length]) : "transparent" }} />}
        </For>
      </div>
    );
  }
  return (
    <Show when={icon().type !== "emoji"} fallback={<div class="ico emoji">{icon().value || "🔗"}</div>}>
      <Show when={icon().type === "auto" && p.tile.kind === "app" && appImg()} fallback={
        <Show when={icon().type === "auto" && p.tile.kind === "link" && host(p.tile.target) && !favFailed()} fallback={<div class="ico" style={{ background: color(), "font-size": letter().length > 1 ? "14px" : "19px" }}>{letter()}</div>}>
          <div class="ico" style={{ background: "var(--card2)", padding: "9px" }}>
            <img src={`https://${host(p.tile.target)}/favicon.ico`} onError={() => setFavFailed(true)} alt="" />
          </div>
        </Show>
      }>
        <div class="ico" style={{ background: "transparent", "box-shadow": "none" }}><img src={appImg()!} alt="" /></div>
      </Show>
    </Show>
  );
}

// ---------- editor ----------
export function TileEditor(p: { tile: Tile | null; onClose: () => void; onSave: (t: Tile) => void }) {
  const t = p.tile;
  const [kind, setKind] = createSignal<Tile["kind"]>(t?.kind ?? "link");
  const [name, setName] = createSignal(t?.name ?? "");
  const [target, setTarget] = createSignal(t?.target ?? "");
  const [iconType, setIconType] = createSignal<TileIcon["type"]>(t?.icon?.type ?? "auto");
  const [iconValue, setIconValue] = createSignal(t?.icon?.value ?? "");
  const [color, setColor] = createSignal(t?.icon?.color ?? COLORS[5]);
  const [appQuery, setAppQuery] = createSignal("");
  const [apps] = createResource(() => kind() === "app", (on) => (on ? api.listApps() : Promise.resolve([] as AppEntry[])));
  const filtered = () => (apps() ?? []).filter((a) => a.name.toLowerCase().includes(appQuery().toLowerCase())).slice(0, 60);

  const submit = () => {
    const n = name().trim() || (kind() === "link" ? host(target()) : "") || "Untitled";
    if (kind() !== "folder" && !target().trim()) return toast(kind() === "app" ? "Pick an app" : "Enter a web address");
    p.onSave({
      id: t?.id ?? uid(),
      kind: kind(),
      name: n,
      target: kind() === "folder" ? undefined : target().trim(),
      icon: kind() === "folder" ? undefined : { type: iconType(), value: iconValue() || undefined, color: iconType() === "letter" ? color() : undefined },
      children: kind() === "folder" ? t?.children ?? [] : undefined,
    });
  };
  const preview = (): Tile => ({ id: "preview", kind: kind(), name: name() || "Name", target: target(), icon: { type: iconType(), value: iconValue(), color: color() }, children: t?.children });

  return (
    <Modal title={t ? "Edit tile" : "Add to Launchpad"} onClose={p.onClose}>
      <div class="field"><span>Type</span>
        <div class="seg">
          <button class={kind() === "link" ? "on" : ""} onClick={() => setKind("link")}><G c="🔗" /> Website</button>
          <button class={kind() === "app" ? "on" : ""} onClick={() => setKind("app")}>▣ App or file</button>
          <button class={kind() === "folder" ? "on" : ""} onClick={() => setKind("folder")}><G c="📁" /> Folder</button>
        </div>
      </div>
      <Show when={kind() === "link"}>
        <label class="field"><span>Web address</span><input value={target()} placeholder="https://… or example.com" onInput={(e) => setTarget(e.currentTarget.value)} /></label>
      </Show>
      <Show when={kind() === "app"}>
        <div class="field"><span>App</span>
          <input value={appQuery()} placeholder="Search installed apps…" onInput={(e) => setAppQuery(e.currentTarget.value)} />
          <div class="app-list">
            <For each={filtered()}>
              {(a) => <button class={target() === a.path ? "sel" : ""} onClick={() => { setTarget(a.path); if (!name()) setName(a.name); }}>{a.name}</button>}
            </For>
          </div>
          <input value={target()} placeholder="…or any path, e.g. ~/Documents/Thesis" onInput={(e) => setTarget(e.currentTarget.value)} />
        </div>
      </Show>
      <label class="field"><span>Name</span><input value={name()} onInput={(e) => setName(e.currentTarget.value)} placeholder={kind() === "folder" ? "e.g. Study" : "Shown under the icon"} /></label>
      <Show when={kind() !== "folder"}>
        <div class="field"><span>Icon</span>
          <div class="row">
            <TileIconView tile={preview()} />
            <div class="seg">
              <button class={iconType() === "auto" ? "on" : ""} onClick={() => setIconType("auto")}>{kind() === "app" ? "App icon" : "Site icon"}</button>
              <button class={iconType() === "emoji" ? "on" : ""} onClick={() => setIconType("emoji")}>Emoji</button>
              <button class={iconType() === "letter" ? "on" : ""} onClick={() => setIconType("letter")}>Letter</button>
            </div>
          </div>
          <Show when={iconType() !== "auto"}>
            <input value={iconValue()} maxLength={iconType() === "emoji" ? 4 : 3} placeholder={iconType() === "emoji" ? "Paste an emoji, e.g. 📚 (⌃⌘Space)" : "Up to 3 characters"} onInput={(e) => setIconValue(e.currentTarget.value)} />
          </Show>
          <Show when={iconType() === "letter"}>
            <div class="color-row"><For each={COLORS}>{(c) => <button class={color() === c ? "sel" : ""} style={{ background: c }} onClick={() => setColor(c)} />}</For></div>
          </Show>
        </div>
      </Show>
      <div class="foot">
        <button class="btn" onClick={p.onClose}>Cancel</button>
        <button class="btn pri spacer" onClick={submit}>{t ? "Save" : "Add"}</button>
      </div>
    </Modal>
  );
}
