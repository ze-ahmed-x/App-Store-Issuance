mod archive;
mod links;
mod store;

use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Mutex, MutexGuard,
    },
    thread,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use tauri::{ipc, AppHandle, Manager, State};
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

use links::{Connection, ScaleEvent};
use store::{fail, Result, Store};

#[derive(Default)]
struct App {
    /// Held for every write, so a backup never copies a file mid-append.
    files: Mutex<()>,
    exports: Mutex<HashMap<u32, Export>>,
    next_export: AtomicU32,
    scale: Mutex<Option<Arc<AtomicBool>>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn store(app: &AppHandle, space: &str) -> Result<Store> {
    let dir = app.path().app_data_dir().map_err(fail("No data folder"))?;
    Store::open(&dir, space)
}

// ---- Records --------------------------------------------------------------

#[tauri::command(async)]
fn list_months(app: AppHandle, space: String) -> Result<Vec<store::MonthFile>> {
    store(&app, &space)?.list_months()
}

/// Raw bytes, so a month never passes through JSON on its way to the page.
#[tauri::command(async)]
fn read_month(app: AppHandle, space: String, month: String) -> Result<ipc::Response> {
    Ok(ipc::Response::new(store(&app, &space)?.read_month(&month)?))
}

#[tauri::command(async)]
fn append_line(app: AppHandle, state: State<App>, space: String, month: String, line: String) -> Result<()> {
    let _guard = lock(&state.files);
    store(&app, &space)?.append_line(&month, &line)
}

#[tauri::command(async)]
fn next_label_seq(app: AppHandle, state: State<App>, space: String, station: String) -> Result<String> {
    let _guard = lock(&state.files);
    store(&app, &space)?.next_label_seq(&station)
}

#[tauri::command(async)]
fn read_doc(app: AppHandle, space: String, name: String) -> Result<Option<String>> {
    store(&app, &space)?.read_doc(&name)
}

#[tauri::command(async)]
fn write_doc(app: AppHandle, state: State<App>, space: String, name: String, text: String) -> Result<()> {
    let _guard = lock(&state.files);
    store(&app, &space)?.write_doc(&name, &text)
}

#[tauri::command(async)]
fn write_practice_month(app: AppHandle, state: State<App>, month: String, text: String) -> Result<()> {
    let _guard = lock(&state.files);
    store(&app, "practice")?.write_practice_month(&month, &text)
}

// ---- Export files ---------------------------------------------------------

/// A file being written. On a PC it is written beside its final name and moved
/// into place at the end, so a pulled USB stick never leaves half an export
/// under the real name.
struct Export {
    file: File,
    part: Option<(PathBuf, PathBuf)>,
}

fn open_for_writing(app: &AppHandle, destination: &str) -> io::Result<File> {
    let Ok(path) = destination.parse::<FilePath>();
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    app.fs().open(path, options)
}

fn open_for_reading(app: &AppHandle, destination: &str) -> io::Result<File> {
    let Ok(path) = destination.parse::<FilePath>();
    let mut options = OpenOptions::new();
    options.read(true);
    app.fs().open(path, options)
}

#[tauri::command(async)]
fn export_begin(app: AppHandle, state: State<App>, destination: String) -> Result<u32> {
    let Ok(path) = destination.parse::<FilePath>();
    let part = match path {
        FilePath::Path(p) => {
            let mut name = p.file_name().ok_or("Choose a file name")?.to_owned();
            name.push(".part");
            Some((p.with_file_name(name), p))
        }
        FilePath::Url(_) => None,
    };
    let file = match &part {
        Some((tmp, _)) => File::create(tmp),
        None => open_for_writing(&app, &destination),
    }
    .map_err(fail("Cannot write to the chosen place"))?;
    let id = state.next_export.fetch_add(1, Ordering::Relaxed);
    lock(&state.exports).insert(id, Export { file, part });
    Ok(id)
}

/// Base64, because Android web views cannot send raw bytes to native code.
#[tauri::command(async)]
fn export_chunk(state: State<App>, id: u32, data: String) -> Result<()> {
    let bytes = STANDARD.decode(data).map_err(fail("Bad export data"))?;
    let mut exports = lock(&state.exports);
    let export = exports.get_mut(&id).ok_or("This export was already closed")?;
    export.file.write_all(&bytes).map_err(fail("Cannot write the file"))
}

#[tauri::command(async)]
fn export_finish(state: State<App>, id: u32) -> Result<()> {
    let export = lock(&state.exports).remove(&id).ok_or("This export was already closed")?;
    store::settle(&export.file).map_err(fail("Cannot finish the file"))?;
    drop(export.file);
    if let Some((tmp, path)) = export.part {
        fs::rename(tmp, path).map_err(fail("Cannot finish the file"))?;
    }
    Ok(())
}

#[tauri::command(async)]
fn export_cancel(state: State<App>, id: u32) {
    if let Some(Export { file, part: Some((tmp, _)) }) = lock(&state.exports).remove(&id) {
        drop(file);
        let _ = fs::remove_file(tmp);
    }
}

// ---- Archive --------------------------------------------------------------

#[tauri::command(async)]
fn archive_list(app: AppHandle, space: String) -> Result<Vec<archive::ArchiveMonth>> {
    archive::list(&store(&app, &space)?)
}

#[tauri::command(async)]
fn archive_backup(
    app: AppHandle,
    state: State<App>,
    space: String,
    months: Vec<String>,
    kind: String,
    destination: String,
    id: String,
    created_at: String,
) -> Result<archive::Receipt> {
    if !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("Bad backup name".into());
    }
    let store = store(&app, &space)?;
    let _guard = lock(&state.files);
    if kind == "folder" {
        return archive::backup_to_folder(&store, &months, &PathBuf::from(destination), &id, &created_at);
    }
    let scratch = app.path().app_cache_dir().map_err(fail("No working folder"))?;
    archive::backup_to_zip(
        &store,
        &months,
        &scratch,
        &id,
        &created_at,
        &destination,
        || open_for_writing(&app, &destination),
        || open_for_reading(&app, &destination),
    )
}

#[tauri::command(async)]
fn archive_remove(app: AppHandle, state: State<App>, space: String, months: Vec<String>) -> Result<archive::Log> {
    let _guard = lock(&state.files);
    // The device's own date decides, not the page's.
    let now = chrono::Local::now();
    archive::remove(
        &store(&app, &space)?,
        &months,
        &now.format("%Y-%m").to_string(),
        &now.format("%Y-%m-%dT%H:%M:%S%:z").to_string(),
    )
}

// ---- Scale and printer ----------------------------------------------------

#[tauri::command(async)]
fn scale_start(state: State<App>, connection: Connection, poll: Option<String>, events: ipc::Channel<ScaleEvent>) {
    let stop = Arc::new(AtomicBool::new(false));
    if let Some(previous) = lock(&state.scale).replace(stop.clone()) {
        previous.store(true, Ordering::Relaxed);
    }
    thread::spawn(move || {
        let poll = poll.filter(|p| !p.is_empty()).map(String::into_bytes);
        links::watch_scale(&connection, poll.as_deref(), &stop, |event| {
            let _ = events.send(event);
        });
    });
}

#[tauri::command(async)]
fn scale_stop(state: State<App>) {
    if let Some(stop) = lock(&state.scale).take() {
        stop.store(true, Ordering::Relaxed);
    }
}

#[tauri::command(async)]
fn printer_send(connection: Connection, data: String, reply_ms: u64) -> Result<Vec<u8>> {
    let bytes = STANDARD.decode(data).map_err(fail("Bad print data"))?;
    links::exchange(&connection, &bytes, reply_ms)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceInfo {
    platform: &'static str,
    serial_ports: Vec<String>,
    windows_printers: Vec<String>,
    data_folder: String,
}

#[tauri::command(async)]
fn device_info(app: AppHandle, space: String) -> Result<DeviceInfo> {
    Ok(DeviceInfo {
        platform: std::env::consts::OS,
        serial_ports: links::serial_ports(),
        windows_printers: links::windows_printers(),
        data_folder: store(&app, &space)?.data_dir().display().to_string(),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    #[cfg(desktop)]
    {
        // Two copies writing the same files could hand out the same label number.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }));
    }
    builder = builder.plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_fs::init());
    builder
        .manage(App::default())
        .invoke_handler(tauri::generate_handler![
            list_months,
            read_month,
            append_line,
            next_label_seq,
            read_doc,
            write_doc,
            write_practice_month,
            export_begin,
            export_chunk,
            export_finish,
            export_cancel,
            archive_list,
            archive_backup,
            archive_remove,
            scale_start,
            scale_stop,
            printer_send,
            device_info,
        ])
        .run(tauri::generate_context!())
        .expect("the app could not start");
}
