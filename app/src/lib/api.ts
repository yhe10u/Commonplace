// Typed wrappers around the Rust commands in src-tauri/src/lib.rs.
import { invoke as send } from "@tauri-apps/api/core";
import { sfx } from "./sound";

// Calls still on their way, so Quit can wait for a save that leaving a box has just started.
const pending = new Map<Promise<unknown>, boolean>(); // → does it write something?
let failedWrites = 0;
// Nothing else watches the boxes behind these (habit notes, to-dos, the Home canvas), so a failed save
// stays counted until that thing is saved: a second Quit must not let it go without asking.
const UNGUARDED = /^(habit_save|tasks_save|layout_save)$/;
const unsaved = new Set<string>();
const WRITES = /_(save|append|create|set|move|rename|delete)/;
const SLOW = /^(lookup_|google_|ideas_|calendar_sync|cover_download|vault_backup|quit_)/; // never waited for
const invoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  const call = send<T>(cmd, args);
  if (SLOW.test(cmd)) return call;
  const writes = WRITES.test(cmd);
  pending.set(call, writes);
  const thing = UNGUARDED.test(cmd) ? `${cmd} ${(args?.habit as { id?: string } | undefined)?.id ?? args?.name ?? ""}` : "";
  call.then(
    () => { pending.delete(call); unsaved.delete(thing); },
    () => { pending.delete(call); if (writes) failedWrites++; if (thing) unsaved.add(thing); },
  );
  return call;
};
export const failures = () => failedWrites;
/** Wait for what's on its way. False if a write failed since `before` (see failures), or still hasn't finished. */
export const settled = async (before = failedWrites, limit = 10_000) => {
  const end = Date.now() + limit;
  do {
    await Promise.race([Promise.allSettled([...pending.keys()]), new Promise((r) => setTimeout(r, limit))]);
    await new Promise((r) => setTimeout(r, 30)); // whatever was waiting on those gets to send its own
  } while (pending.size && Date.now() < end);
  return failedWrites === before && !unsaved.size && ![...pending.values()].some(Boolean);
};

export interface VaultInfo { path: string; name: string }
export interface InitInfo { config: Record<string, any>; vault: VaultInfo | null; defaultVaultPath: string; vaultError?: string | null }

export interface Entry {
  date: string; path: string; exists: boolean; title: string;
  mood: number | null; energy: number | null; tags: string[]; body: string;
}
export interface EntrySummary {
  date: string; path: string; title: string; mood: number | null; energy: number | null; words: number; excerpt: string;
}
export interface DayPoint { date: string; mood: number | null; energy: number | null; words: number }
export interface JournalStats {
  streak: number; bestStreak: number; entries: number; words: number;
  moodAvg30: number | null; energyAvg30: number | null; writtenToday: boolean;
}
export interface IconPack { name: string; icons: { name: string; src: string }[] }
export interface Template { name: string; path: string; icon: string; isDefault: boolean }
export interface JournalFilter { query?: string; from?: string; to?: string; tags?: string[]; limit?: number }
export interface Related { path: string; module: "journal" | "note"; date: string; title: string; score: number; then: string; now: string }
export type TemplateTarget = "journal" | "note";
export interface NoteFilter { query?: string; from?: string; to?: string; tags?: string[]; kind?: NoteKind }
export interface IdeasStatus { enabled: boolean; state: "off" | "loading" | "indexing" | "ready" | "error"; done: number; total: number; error: string }
export interface TemplateDoc { name: string; icon: string; body: string }
export interface SearchHit { path: string; module: string; title: string; date: string | null; snippet: string }
export interface Backlink { path: string; module: string; title: string; date: string | null; snippet: string }
export interface LinkTarget { module: string; path: string | null; key: string; label: string }

export interface Schedule { type: "daily" | "weekdays" | "per_week"; days: number[]; times: number }
export interface Habit {
  id: string; path: string; name: string; icon: string; color: string;
  kind: "check" | "count" | "duration"; target: number; unit: string; schedule: Schedule;
  area: string; archived: boolean; created: string; order: number; notes?: string | null;
}
export interface Checkin { date: string; habit: string; value: number; note: string }
export interface HabitStats {
  id: string; streak: number; best: number; rate30: number | null; weekDone: number;
  dueToday: boolean; doneToday: boolean; valueToday: number;
}
export interface HabitSummary {
  habits: HabitStats[]; todayDue: number; todayDone: number; perfectDays: number;
  rate30: number | null; longestStreak: number;
}
export interface HeatDay { date: string; ratio: number | null }
export interface AppEntry { name: string; path: string }

export interface TileIcon { type: "auto" | "emoji" | "letter"; value?: string; color?: string }
export interface Tile {
  id: string; kind: "link" | "app" | "folder"; name: string; target?: string;
  icon?: TileIcon; children?: Tile[];
}
export interface Widget { id: string; type: string; x: number; y: number; w: number; h: number; config: Record<string, any> }
export interface Layout { widgets: Widget[] }


export type NoteKind = "fleeting" | "literature" | "permanent" | "moc" | "login";
export interface Note {
  id: string; path: string; title: string; kind: NoteKind; tags: string[]; source: string; cover: string;
  seq: string; created: string; updated: number; body: string;
  /** "" for an ordinary note, "global" when the body is encrypted; readable is false while locked */
  lock: string; readable: boolean; recovery: boolean; bio: boolean;
}
export interface NoteSummary {
  path: string; title: string; kind: NoteKind; tags: string[]; seq: string; updated: number; created: string; excerpt: string; linksIn: number; locked: boolean;
}
export interface Mention { path: string; module: string; title: string; snippet: string }
export interface GraphNode { path: string; title: string; module: string; kind: string; depth: number; date: string }
export interface Graph { nodes: GraphNode[]; edges: [string, string][] }
export interface NoteCounts { total: number; byKind: Record<string, number>; tags: [string, number][] }


export type FieldType = "text" | "number" | "checkbox" | "select" | "multi_select" | "status" | "date" | "rating" | "url" | "relation";
export interface SelectOption { value: string; color: string }
export interface Field { key: string; name: string; type: FieldType; options?: SelectOption[]; to?: string; max?: number }
export interface Filter {
  field: string;
  op: "is" | "is_not" | "contains" | "empty" | "not_empty" | "gt" | "lt" | "this_week" | "this_month" | "this_year" | "before_today" | "from_today";
  value: any;
}
export type TotalKind = "sum" | "avg" | "min" | "max" | "count";
export type ViewType = "table" | "board" | "gallery" | "list" | "calendar" | "timeline" | "chart";
export interface View {
  id: string; name: string; type: ViewType; groupBy?: string; sortBy?: string; sortDesc?: boolean;
  fields: string[]; cover?: string; filters: Filter[];
  /** calendar and timeline: the date field a record sits on (timeline: its start); timeline: where it ends */
  dateField?: string; endField?: string;
  /** chart: bars or donut, and the number field to add up (none = count records) */
  chart?: "bars" | "donut"; measure?: string;
  /** gallery: record path → [columns, rows] */
  sizes?: Record<string, [number, number]>;
  /** column totals: field key → how */
  totals?: Record<string, TotalKind>;
}
export type LookupProvider = "books" | "anime" | "movies" | "shows" | "manga" | "games" | "music";
export interface Lookup { provider: LookupProvider; map: Record<string, string> }
export interface RecentVault { path: string; name: string; opened: string; exists: boolean }
export interface LookupItem { title: string; medium: string; subtitle: string; year?: number; cover?: string; fields: Record<string, any> }
export interface Module {
  id: string; name: string; icon: string; color: string; folder: string; description: string; kind?: string;
  fields: Field[]; views: View[]; template: string; count?: number; lookup?: Lookup | null;
  /** templates only: picker category and example records */
  category?: string; examples?: { title: string; values: Record<string, any> }[];
}
export interface RecordData {
  path: string; title: string; module: string; values: Record<string, any>; body?: string | null; updated: number; excerpt: string;
}


export interface CalEvent {
  id: string; layer: string; title: string; date: string; endDate?: string; start?: string; end?: string;
  allDay: boolean; color: string; location: string; path?: string; recurring: boolean; calendar: string;
  repeat?: string; notes?: string; readOnly: boolean;
}
export interface LocalCalendar { name: string; color: string }
/** One line of Tasks.md: `- [ ] text 📅 YYYY-MM-DD` */
export interface Task { text: string; done: boolean; date?: string }
export interface Subscription { id: string; name: string; url: string; color: string; enabled: boolean; lastSync: number; lastError: string; eventCount: number }
export interface CalConfig { calendars: LocalCalendar[]; subscriptions: Subscription[] }
export interface LinkedCal { id: string; name: string; local: string; color: string; timeZone: string; readOnly: boolean; lastSync: number; lastError: string; count: number }
export interface GoogleSettings { clientId: string; account: string; calendars: LinkedCal[]; lastSync: number; lastError: string }
export interface GoogleCal { id: string; name: string; color: string; timeZone: string; readOnly: boolean; primary: boolean }
export interface GoogleReport { pulled: number; pushed: number; removed: number; errors: string[] }
export interface CalLayer { id: string; name: string; color: string; kind: "journal" | "local" | "ics" | "record"; enabled?: boolean; group?: string; sub?: string; icon?: string }
export interface SyncResult { id: string; ok: boolean; events: number; error: string }

export const api = {
  init: () => invoke<InitInfo>("app_init"),
  openVault: (path: string, sample: boolean, force = false) => invoke<VaultInfo>("vault_open", { path, sample, force }),
  vaultRecents: () => invoke<RecentVault[]>("vault_recents"),
  vaultForget: (path: string) => invoke<void>("vault_forget", { path }),
  vaultClose: () => invoke<void>("vault_close"),
  rebuildIndex: () => invoke<{ files: number; updated: number; removed: number }>("vault_rebuild_index"),
  setConfig: (patch: Record<string, any>) => invoke<Record<string, any>>("config_set", { patch }),

  journalGet: (date: string) => invoke<Entry>("journal_get", { date }),
  journalSave: (entry: Entry) => invoke<Entry>("journal_save", { entry }),
  journalDelete: (date: string) => invoke<void>("journal_delete", { date }).then((r) => { sfx("delete"); return r; }),
  journalList: (limit: number, before?: string) => invoke<EntrySummary[]>("journal_list", { limit, before }),
  journalRange: (from: string, to: string) => invoke<DayPoint[]>("journal_range", { from, to }),
  journalStats: (today: string) => invoke<JournalStats>("journal_stats", { today }),
  onThisDay: (date: string) => invoke<EntrySummary[]>("journal_on_this_day", { date }),
  templates: (target: TemplateTarget = "journal") => invoke<Template[]>("journal_templates", { target }),
  noteTemplate: (name: string, title: string) => invoke<string>("note_template", { name, title }),
  notesFind: (filter: NoteFilter) => invoke<NoteSummary[]>("notes_find", { filter }),
  notesTags: () => invoke<[string, number][]>("notes_tags"),
  applyTemplate: (name: string, date: string) => invoke<string>("journal_apply_template", { name, date }),
  journalFind: (filter: JournalFilter) => invoke<EntrySummary[]>("journal_find", { filter }),
  journalTags: () => invoke<[string, number][]>("journal_tags"),
  ideasStatus: () => invoke<IdeasStatus>("ideas_status"),
  ideasStart: () => invoke<void>("ideas_start"),
  ideasRelated: (date: string, body: string) => invoke<Related[]>("ideas_related", { date, body, only: "journal" }),
  ideasRelatedNote: (path: string, body: string) => invoke<Related[]>("ideas_related", { path, body }),
  ideasSearch: (query: string, only: "journal" | "note" = "journal") => invoke<Related[]>("ideas_search", { query, only }),
  templateGet: (name: string) => invoke<TemplateDoc>("journal_template_get", { name }),
  templateSave: (old: string | null, template: TemplateDoc, target: TemplateTarget = "journal") => invoke<string>("journal_template_save", { old, template, target }),
  templateDelete: (name: string, target: TemplateTarget = "journal") => invoke<void>("journal_template_delete", { name, target }),
  templateDefault: (name: string, target: TemplateTarget = "journal") => invoke<void>("journal_template_default", { name, target }),
  search: (query: string, module?: string, limit?: number) => invoke<SearchHit[]>("search", { query, module, limit }),

  backlinks: (path: string) => invoke<Backlink[]>("backlinks", { path }),
  resolveLink: (target: string) => invoke<LinkTarget | null>("resolve_link", { target }),
  linkTargets: (query: string) => invoke<LinkTarget[]>("link_targets", { query }),

  habits: () => invoke<Habit[]>("habits_list"),
  habitGet: (id: string) => invoke<Habit>("habit_get", { id }),
  habitSave: (habit: Habit, today: string) => invoke<Habit>("habit_save", { habit, today }),
  habitDelete: (id: string) => invoke<void>("habit_delete", { id }).then((r) => { sfx("delete"); return r; }),
  habitsReorder: (ids: string[]) => invoke<void>("habits_reorder", { ids }),
  checkins: (from: string, to: string) => invoke<Checkin[]>("checkins_range", { from, to }),
  setCheckin: (date: string, habit: string, value: number | null, note?: string) =>
    invoke<void>("checkin_set", { date, habit, value, note }).then((r) => { sfx(value ? "check" : "uncheck"); return r; }),
  habitSummary: (today: string) => invoke<HabitSummary>("habits_summary", { today }),
  habitHeatmap: (from: string, to: string, habit?: string) => invoke<HeatDay[]>("habits_heatmap", { from, to, habit }),
  habitsDoneOn: (date: string) => invoke<Habit[]>("habits_done_on", { date }),

  layoutGet: (name = "home") => invoke<Layout>("layout_get", { name }),
  layoutSave: (layout: Layout, name = "home") => invoke<void>("layout_save", { name, layout }),
  layoutReset: (name = "home") => invoke<Layout>("layout_reset", { name }),
  iconPacks: () => invoke<IconPack[]>("icon_packs"),
  iconPackImport: (folder: string, name: string) => invoke<IconPack>("icon_pack_import", { folder, name }),
  iconPackRemove: (name: string) => invoke<void>("icon_pack_remove", { name }),
  open: (target: string) => invoke<void>("open_target", { target }),
  widgetNetworkBlock: () => invoke<void>("widget_network_block"),
  reveal: (path: string) => invoke<void>("reveal", { path }),
  listApps: () => invoke<AppEntry[]>("list_apps"),
  appIcon: (path: string) => invoke<string | null>("app_icon", { path }),
  notes: (kind?: NoteKind, tag?: string) => invoke<NoteSummary[]>("notes_list", { kind, tag }),
  noteGet: (path: string) => invoke<Note>("note_get", { path }),
  noteCreate: (title: string, kind: NoteKind, body?: string, folder?: string) => invoke<Note>("note_create", { title, kind, body, folder }),
  noteFolders: () => invoke<string[]>("note_folders"),
  noteFolderCreate: (folder: string) => invoke<string>("note_folder_create", { folder }),
  noteFolderRename: (folder: string, name: string) => invoke<string>("note_folder_rename", { folder, name }),
  noteFolderDelete: (folder: string) => invoke<void>("note_folder_delete", { folder }).then((r) => { sfx("delete"); return r; }),
  noteMove: (path: string, folder: string) => invoke<string>("note_move", { path, folder }),
  noteSave: (note: Note) => invoke<Note>("note_save", { note }),
  lockStatus: () => invoke<{ configured: boolean; unlocked: boolean; soloOpen: number; bioAvailable: boolean; bioEnabled: boolean; damaged: boolean }>("lock_status"),
  lockSetup: (password: string) => invoke<string>("lock_setup", { password }),
  lockUnlock: (password: string) => invoke<void>("lock_unlock", { password }),
  lockUnlockRecovery: (phrase: string) => invoke<void>("lock_unlock_recovery", { phrase }),
  lockLock: () => invoke<void>("lock_lock"),
  privateSeal: (text: string) => invoke<string>("private_seal", { text }),
  privateOpen: (sealed: string) => invoke<string>("private_open", { sealed }),
  lockChangePassword: (old: string | null, newPassword: string) => invoke<void>("lock_change_password", { old, new: newPassword }),
  noteLock: (path: string, hideTitle: boolean) => invoke<Note>("note_lock", { path, hideTitle }),
  noteLockSolo: (path: string, password: string, recovery: boolean, hideTitle: boolean) => invoke<{ note: Note; phrase: string | null }>("note_lock_solo", { path, password, recovery, hideTitle }),
  noteUnlockSolo: (path: string, password: string) => invoke<Note>("note_unlock_solo", { path, password }),
  noteUnlockSoloRecovery: (path: string, phrase: string) => invoke<Note>("note_unlock_solo_recovery", { path, phrase }),
  noteChangeSoloPassword: (path: string, old: string | null, newPassword: string) => invoke<void>("note_change_solo_password", { path, old, new: newPassword }),
  lockBioEnable: () => invoke<void>("lock_bio_enable"),
  lockBioDisable: () => invoke<void>("lock_bio_disable"),
  lockUnlockBio: () => invoke<void>("lock_unlock_bio"),
  noteBioEnable: (path: string) => invoke<void>("note_bio_enable", { path }),
  noteBioDisable: (path: string) => invoke<void>("note_bio_disable", { path }),
  noteUnlockSoloBio: (path: string) => invoke<Note>("note_unlock_solo_bio", { path }),
  clipboardCopySecret: (text: string, seconds: number) => invoke<void>("clipboard_copy_secret", { text, seconds }),
  loginCreate: (title: string, fields: { url: string; username: string; password: string; totp: string }, notes: string, hideTitle: boolean) => invoke<Note>("login_create", { title, fields, notes, hideTitle }),
  loginsImport: (path: string, hideTitle: boolean) => invoke<{ created: number; skipped: number }>("logins_import", { path, hideTitle }),
  setContentProtected: (on: boolean) => invoke<void>("set_content_protected", { on }),
  noteRemoveLock: (path: string) => invoke<Note>("note_remove_lock", { path }),
  noteDelete: (path: string) => invoke<void>("note_delete", { path }).then((r) => { sfx("delete"); return r; }),
  noteUnlinked: (path: string) => invoke<Mention[]>("note_unlinked", { path }),
  noteLinkMention: (src: string, title: string) => invoke<boolean>("note_link_mention", { src, title }),
  noteGraph: (path: string, depth = 2) => invoke<Graph>("note_graph", { path, depth }),
  noteContinue: (path: string, title: string) => invoke<Note>("note_continue", { path, title }),
  noteSequence: (path: string) => invoke<{ parent: NoteSummary | null; children: NoteSummary[] }>("note_sequence", { path }),
  noteCounts: () => invoke<NoteCounts>("notes_counts"),
  noteRandom: () => invoke<NoteSummary | null>("note_random"),
  graphAll: (include: string[]) => invoke<Graph>("graph_all", { include }),
  pagePart: (target: string) => invoke<{ path: string; title: string; module: string; text: string; found: boolean }>("page_part", { target }),
  noteRelated: (path: string) => invoke<(Omit<NoteSummary, "kind"> & { kind: NoteKind | "journal" | "record" })[]>("note_related", { path }),
  modules: () => invoke<Module[]>("modules_list"),
  moduleSave: (module: Module) => invoke<Module>("module_save", { module }),
  moduleDelete: (id: string) => invoke<void>("module_delete", { id }).then((r) => { sfx("delete"); return r; }),
  moduleRenameOption: (id: string, field: string, old: string, value: string) => invoke<number>("module_rename_option", { id, field, old, new: value }),
  moduleTemplates: () => invoke<Module[]>("module_templates"),
  records: (module: string) => invoke<RecordData[]>("records_list", { module }),
  recordGet: (path: string) => invoke<RecordData>("record_get", { path }),
  recordCreate: (module: string, title: string, values?: Record<string, any>, folder?: string) => invoke<RecordData>("record_create", { module, title, values, folder }),
  /** Folders inside a collection (empty ones too), e.g. "Fiction", "Fiction/Fantasy". */
  recordFolders: (module: string) => invoke<string[]>("record_folders", { module }),
  recordFolderCreate: (module: string, folder: string) => invoke<string>("record_folder_create", { module, folder }),
  recordFolderRename: (module: string, folder: string, name: string) => invoke<string>("record_folder_rename", { module, folder, name }),
  recordFolderMove: (module: string, folder: string, into: string) => invoke<string>("record_folder_move", { module, folder, into }),
  recordFolderDelete: (module: string, folder: string) => invoke<void>("record_folder_delete", { module, folder }),
  recordMove: (path: string, folder: string) => invoke<RecordData>("record_move", { path, folder }),
  recordSave: (record: RecordData) => invoke<RecordData>("record_save", { record }),
  /** Have the next save of this record keep a history copy of what is on disk now. */
  recordKeepVersion: (path: string) => invoke<void>("record_keep_version", { path }),
  recordDelete: (path: string) => invoke<void>("record_delete", { path }).then((r) => { sfx("delete"); return r; }),
  calEvents: (from: string, to: string) => invoke<CalEvent[]>("calendar_events", { from, to }),
  calLayers: () => invoke<CalLayer[]>("calendar_layers"),
  calConfig: () => invoke<CalConfig>("calendar_config"),
  calConfigSave: (config: CalConfig) => invoke<CalConfig>("calendar_config_save", { config }),
  /** Rename one of your calendars; its events move with it. */
  tasks: () => invoke<Task[]>("tasks_list"),
  tasksSave: (tasks: Task[]) => invoke<Task[]>("tasks_save", { tasks }),
  calRename: (old: string, name: string) => invoke<CalConfig>("calendar_rename", { old, new: name }),
  calSync: (id?: string) => invoke<SyncResult[]>("calendar_sync", { id }),
  googleStatus: () => invoke<{ settings: GoogleSettings; connected: boolean }>("google_status"),
  googleConnect: (clientId: string, clientSecret: string) => invoke<GoogleSettings>("google_connect", { clientId, clientSecret }),
  googleCalendars: () => invoke<GoogleCal[]>("google_calendars"),
  googleLink: (calendars: LinkedCal[]) => invoke<GoogleSettings>("google_link", { calendars }),
  googleDisconnect: () => invoke<GoogleSettings>("google_disconnect"),
  googleSync: () => invoke<GoogleReport>("google_sync"),
  eventGet: (path: string) => invoke<CalEvent>("event_get", { path }),
  eventSave: (event: Partial<CalEvent> & { title: string; date: string }) => invoke<CalEvent>("event_save", { event }),
  eventSkip: (path: string, date: string) => invoke<void>("event_skip", { path, date }),
  eventDelete: (path: string) => invoke<void>("event_delete", { path }).then((r) => { sfx("delete"); return r; }),
  lookupSearch: (provider: LookupProvider, query: string) => invoke<LookupItem[]>("lookup_search", { provider, query }),
  lookupSearchAll: (query: string) => invoke<LookupItem[]>("lookup_search_all", { query }),
  coverDownload: (url: string, title: string) => invoke<string>("cover_download", { url, title }),
  quitSeen: () => invoke<void>("quit_seen"),
  quitShow: () => invoke<void>("quit_show"),
  quitNow: () => invoke<void>("quit_now"),
  journalAppend: (date: string, text: string) => invoke<Entry>("journal_append", { date, text }),
  captureClose: () => invoke<void>("capture_close"),
  captureOpen: () => invoke<void>("capture_open"),
  captureShortcutGet: () => invoke<string>("capture_shortcut_get"),
  captureShortcutSet: (accel: string) => invoke<string>("capture_shortcut_set", { accel }),
  claudeStatus: () => invoke<{ exe: string; installedInApplications: boolean; desktopFound: boolean; desktopConnected: boolean }>("claude_status"),
  claudeDesktopConnect: () => invoke<string>("claude_desktop_connect"),
  vaultBackup: (dest: string) => invoke<{ path: string; files: number; bytes: number }>("vault_backup", { dest }),
  autostartGet: () => invoke<boolean>("autostart_get"),
  autostartSet: (on: boolean) => invoke<boolean>("autostart_set", { on }),
};
