//! Notes: listing, folders, saving, and what connects them (mentions, graph, sequence).
use super::{err, AppState, Res};
use crate::{journal, notes};
use tauri::{State};

#[tauri::command]
pub fn note_template(state: State<AppState>, name: String, title: String) -> Res<String> {
    Ok(journal::note_template(&*state.vault()?, &name, &title))
}

#[tauri::command]
pub fn notes_find(state: State<AppState>, filter: notes::Filter) -> Res<Vec<notes::NoteSummary>> {
    notes::find(&*state.vault()?, &filter).map_err(err)
}

#[tauri::command]
pub fn notes_tags(state: State<AppState>) -> Res<Vec<(String, i64)>> {
    notes::tags(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub fn notes_list(state: State<AppState>, kind: Option<String>, tag: Option<String>) -> Res<Vec<notes::NoteSummary>> {
    notes::list(&*state.vault()?, kind.as_deref(), tag.as_deref()).map_err(err)
}

#[tauri::command]
pub fn note_get(state: State<AppState>, path: String) -> Res<notes::Note> {
    notes::get(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
pub fn note_create(state: State<AppState>, title: String, kind: String, body: Option<String>, folder: Option<String>) -> Res<notes::Note> {
    notes::create_in(&*state.vault()?, folder.as_deref().unwrap_or(""), &title, &kind, body.as_deref().unwrap_or(""), "").map_err(err)
}

#[tauri::command]
pub fn note_folders(state: State<AppState>) -> Res<Vec<String>> {
    notes::folders(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub fn note_folder_create(state: State<AppState>, folder: String) -> Res<String> {
    notes::folder_create(&*state.vault()?, &folder).map_err(err)
}

#[tauri::command]
pub fn note_folder_rename(state: State<AppState>, folder: String, name: String) -> Res<String> {
    notes::folder_rename(&*state.vault()?, &folder, &name).map_err(err)
}

#[tauri::command]
pub fn note_folder_delete(state: State<AppState>, folder: String) -> Res<()> {
    notes::folder_delete(&*state.vault()?, &folder).map_err(err)
}

#[tauri::command]
pub fn note_move(state: State<AppState>, path: String, folder: String) -> Res<String> {
    notes::move_note(&*state.vault()?, &path, &folder).map_err(err)
}

#[tauri::command]
pub fn note_save(state: State<AppState>, note: notes::Note) -> Res<notes::Note> {
    notes::save(&*state.vault()?, &note).map_err(err)
}

#[tauri::command]
pub fn note_delete(state: State<AppState>, path: String) -> Res<()> {
    notes::delete(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
pub fn note_unlinked(state: State<AppState>, path: String) -> Res<Vec<notes::Mention>> {
    notes::unlinked_mentions(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
pub fn note_link_mention(state: State<AppState>, src: String, title: String) -> Res<bool> {
    notes::link_mention(&*state.vault()?, &src, &title).map_err(err)
}

#[tauri::command]
pub fn note_graph(state: State<AppState>, path: String, depth: Option<u32>) -> Res<notes::Graph> {
    notes::graph(&*state.vault()?, &path, depth.unwrap_or(2), 60).map_err(err)
}

#[tauri::command]
pub fn page_part(state: State<AppState>, target: String) -> Res<notes::PagePart> {
    notes::page_part(&*state.vault()?, &target).map_err(err)
}

#[tauri::command]
pub fn note_related(state: State<AppState>, path: String) -> Res<Vec<notes::NoteSummary>> {
    notes::related(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
pub fn graph_all(state: State<AppState>, include: Vec<String>) -> Res<notes::Graph> {
    notes::graph_all(&*state.vault()?, &include, 800).map_err(err)
}

#[tauri::command]
pub fn note_continue(state: State<AppState>, path: String, title: String) -> Res<notes::Note> {
    notes::continue_from(&*state.vault()?, &path, &title).map_err(err)
}

#[tauri::command]
pub fn note_sequence(state: State<AppState>, path: String) -> Res<notes::Sequence> {
    notes::sequence(&*state.vault()?, &path).map_err(err)
}

#[tauri::command]
pub fn notes_counts(state: State<AppState>) -> Res<notes::Counts> {
    notes::counts(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub fn note_random(state: State<AppState>) -> Res<Option<notes::NoteSummary>> {
    notes::random(&*state.vault()?).map_err(err)
}
