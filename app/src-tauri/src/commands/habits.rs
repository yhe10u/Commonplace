//! Habits and check-ins.
use super::{err, AppState, Res};
use crate::habits;
use tauri::{State};

#[tauri::command]
pub fn habits_list(state: State<AppState>) -> Res<Vec<habits::Habit>> {
    habits::list(&*state.vault()?).map_err(err)
}

#[tauri::command]
pub fn habit_get(state: State<AppState>, id: String) -> Res<habits::Habit> {
    habits::get(&*state.vault()?, &id).map_err(err)
}

#[tauri::command]
pub fn habit_save(state: State<AppState>, habit: habits::Habit, today: String) -> Res<habits::Habit> {
    habits::save(&*state.vault()?, &habit, &today).map_err(err)
}

#[tauri::command]
pub fn habit_delete(state: State<AppState>, id: String) -> Res<()> {
    habits::delete(&*state.vault()?, &id).map_err(err)
}

#[tauri::command]
pub fn habits_reorder(state: State<AppState>, ids: Vec<String>) -> Res<()> {
    habits::reorder(&*state.vault()?, &ids).map_err(err)
}

#[tauri::command]
pub fn checkins_range(state: State<AppState>, from: String, to: String) -> Res<Vec<habits::Checkin>> {
    habits::checkins(&*state.vault()?, &from, &to).map_err(err)
}

#[tauri::command]
pub fn checkin_set(state: State<AppState>, date: String, habit: String, value: Option<f64>, note: Option<String>) -> Res<()> {
    habits::set_checkin(&*state.vault()?, &date, &habit, value, note.as_deref().unwrap_or("")).map_err(err)
}

#[tauri::command]
pub fn habits_summary(state: State<AppState>, today: String) -> Res<habits::Summary> {
    habits::summary(&*state.vault()?, &today).map_err(err)
}

#[tauri::command]
pub fn habits_heatmap(state: State<AppState>, from: String, to: String, habit: Option<String>) -> Res<Vec<habits::HeatDay>> {
    habits::heatmap(&*state.vault()?, &from, &to, habit.as_deref()).map_err(err)
}

#[tauri::command]
pub fn habits_done_on(state: State<AppState>, date: String) -> Res<Vec<habits::Habit>> {
    habits::done_on_day(&*state.vault()?, &date).map_err(err)
}
