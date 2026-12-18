//! Tauri glue for the Quadton desktop shell. All engine, networking and
//! storage work runs in native Rust crates; the TypeScript frontend only
//! draws the browser shell UI and calls these commands.

use std::sync::Arc;

use quadton_desktop_core::{AppInfo, DesktopCore, ExtensionFetchResult, PageInfo};
use quadton_net::ReqwestFetcher;
use quadton_store::{BookmarkEntry, HistoryEntry, Settings, SettingsPatch, Store};
use tauri::{Manager, State};

struct AppState {
    core: Arc<DesktopCore>,
}

fn error_message(err: quadton_desktop_core::DesktopError) -> String {
    err.message
}

#[tauri::command]
async fn desktop_load_page(
    state: State<'_, AppState>,
    tab_id: String,
    url: String,
    width: u32,
    height: u32,
    private_tab: bool,
) -> Result<PageInfo, String> {
    let core = Arc::clone(&state.core);
    core.load_page(&tab_id, &url, width, height, private_tab)
        .await
        .map_err(error_message)
}

#[tauri::command]
fn desktop_scroll_page(
    state: State<'_, AppState>,
    tab_id: String,
    width: u32,
    height: u32,
    scroll_y: f64,
) -> Result<PageInfo, String> {
    state
        .core
        .scroll_page(&tab_id, width, height, scroll_y)
        .map_err(error_message)
}

#[tauri::command]
fn desktop_find(
    state: State<'_, AppState>,
    tab_id: String,
    query: String,
    direction: i32,
    width: u32,
    height: u32,
) -> Result<PageInfo, String> {
    state
        .core
        .find_in_page(&tab_id, &query, direction, width, height)
        .map_err(error_message)
}

#[tauri::command]
async fn desktop_pump_page(state: State<'_, AppState>, tab_id: String) -> Result<PageInfo, String> {
    let core = Arc::clone(&state.core);
    core.pump_page(&tab_id).await.map_err(error_message)
}

#[tauri::command]
fn desktop_click_page(
    state: State<'_, AppState>,
    tab_id: String,
    x: f64,
    y: f64,
) -> Result<PageInfo, String> {
    state.core.click_page(&tab_id, x, y).map_err(error_message)
}

#[tauri::command]
fn desktop_input_text(state: State<'_, AppState>, tab_id: String, text: String) -> Result<PageInfo, String> {
    state.core.insert_text_page(&tab_id, &text).map_err(error_message)
}

#[tauri::command]
async fn desktop_extension_fetch(
    state: State<'_, AppState>,
    url: String,
) -> Result<ExtensionFetchResult, String> {
    let core = Arc::clone(&state.core);
    core.extension_fetch(&url).await.map_err(error_message)
}

#[tauri::command]
fn desktop_set_extension_css(state: State<'_, AppState>, css: String) -> Result<Vec<PageInfo>, String> {
    state.core.set_extension_css(&css).map_err(error_message)
}

#[tauri::command]
fn desktop_frame(state: State<'_, AppState>, tab_id: String) -> Result<tauri::ipc::Response, String> {
    let bytes = state.core.frame(&tab_id).map_err(error_message)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn desktop_close_tab(state: State<'_, AppState>, tab_id: String) {
    state.core.close_tab(&tab_id);
}

#[tauri::command]
fn desktop_history_list(
    state: State<'_, AppState>,
    query: String,
    limit: usize,
) -> Result<Vec<HistoryEntry>, String> {
    state.core.history_list(&query, limit).map_err(error_message)
}

#[tauri::command]
fn desktop_history_delete(state: State<'_, AppState>, id: i64) -> Result<bool, String> {
    state.core.history_delete(id).map_err(error_message)
}

#[tauri::command]
fn desktop_history_clear(state: State<'_, AppState>) -> Result<usize, String> {
    state.core.history_clear().map_err(error_message)
}

#[tauri::command]
fn desktop_bookmarks_list(state: State<'_, AppState>, query: String) -> Result<Vec<BookmarkEntry>, String> {
    state.core.bookmarks_list(&query).map_err(error_message)
}

#[tauri::command]
fn desktop_bookmark_add(
    state: State<'_, AppState>,
    url: String,
    title: String,
) -> Result<BookmarkEntry, String> {
    state.core.bookmark_add(&url, &title).map_err(error_message)
}

#[tauri::command]
fn desktop_bookmark_remove(state: State<'_, AppState>, id: i64) -> Result<bool, String> {
    state.core.bookmark_remove(id).map_err(error_message)
}

#[tauri::command]
fn desktop_settings(state: State<'_, AppState>) -> Result<Settings, String> {
    state.core.settings().map_err(error_message)
}

#[tauri::command]
fn desktop_update_settings(state: State<'_, AppState>, patch: SettingsPatch) -> Result<Settings, String> {
    state.core.update_settings(patch).map_err(error_message)
}

#[tauri::command]
fn desktop_app_info(state: State<'_, AppState>) -> AppInfo {
    state.core.app_info()
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("quadton.sqlite3");
            let store = Store::open(&db_path)?;
            let core = DesktopCore::new(store, Arc::new(ReqwestFetcher));
            app.manage(AppState { core: Arc::new(core) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop_load_page,
            desktop_scroll_page,
            desktop_find,
            desktop_pump_page,
            desktop_click_page,
            desktop_input_text,
            desktop_extension_fetch,
            desktop_set_extension_css,
            desktop_frame,
            desktop_close_tab,
            desktop_history_list,
            desktop_history_delete,
            desktop_history_clear,
            desktop_bookmarks_list,
            desktop_bookmark_add,
            desktop_bookmark_remove,
            desktop_settings,
            desktop_update_settings,
            desktop_app_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Quadton Browser");
}
