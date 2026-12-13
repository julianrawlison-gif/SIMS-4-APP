//! Sims 4 Mod Scanner — desktop backend.
//! The scanning logic lives in the shared JavaScript engine; this side gives it
//! fast disk access, moves files in and out of quarantine, and installs updates.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const MOD_EXTS: [&str; 5] = ["package", "ts4script", "zip", "rar", "7z"];
const INSTALL_EXTS: [&str; 2] = ["package", "ts4script"];

/// True for OneDrive/cloud "online-only" placeholders, which Windows would download in full if read.
fn cloud_only(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let a = m.file_attributes();
        return a & (0x1000 | 0x40000 | 0x400000) != 0; // OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS
    }
    #[cfg(not(windows))]
    {
        let _ = m;
        false
    }
}

fn ext_of(p: &Path) -> String {
    p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

fn mtime_ms(meta: &fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

/// Accept only plain relative paths like "CC/Hair/x.package" (no "..", no drive letters).
fn safe_rel(rel: &str) -> Result<PathBuf, String> {
    let p = Path::new(rel);
    if rel.is_empty() || p.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(format!("Refusing unsafe path: {rel}"));
    }
    Ok(p.to_path_buf())
}

/// Pick a free name: "x.package", then "x (2).package", "x (3).package"...
fn free_name(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = path.extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
    let dir = path.parent().unwrap_or(Path::new(""));
    (2..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap()
}

/// Rename, falling back to copy + delete when moving across drives.
fn move_file(src: &Path, dst: &Path) -> io::Result<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::copy(src, dst)?;
            fs::remove_file(src)
        }
    }
}

// ---------------------------------------------------------------- folders

#[derive(Serialize)]
struct Dirs {
    mods: Option<String>,
    desktop: Option<String>,
    downloads: Option<String>,
}

/// Today's quarantine folder on the Desktop (falls back to next to the Mods folder).
#[tauri::command]
fn quarantine_dir(mods_root: String, date: String) -> String {
    let base = dirs::desktop_dir().filter(|d| d.is_dir())
        .unwrap_or_else(|| Path::new(&mods_root).parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from(&mods_root)));
    base.join(format!("Sims4_Mod_Quarantine_{date}")).to_string_lossy().to_string()
}

#[tauri::command]
fn default_dirs() -> Dirs {
    let s = |p: PathBuf| p.to_string_lossy().to_string();
    // dirs::document_dir() asks Windows for the real Documents folder, so OneDrive redirection is handled.
    let mods = dirs::document_dir()
        .map(|d| d.join("Electronic Arts").join("The Sims 4").join("Mods"))
        .filter(|p| p.is_dir())
        .map(s);
    Dirs { mods, desktop: dirs::desktop_dir().map(s), downloads: dirs::download_dir().map(s) }
}

#[derive(Serialize)]
struct Entry {
    path: String, // "<root folder name>/<relative path>" with forward slashes
    abs: String,
    size: u64,
    mtime: f64,
}

#[tauri::command]
async fn list_files(root: String) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(&root);
        if !root.is_dir() {
            return Err(format!("Folder not found: {}", root.display()));
        }
        let root_name = root.file_name().and_then(|n| n.to_str()).unwrap_or("Mods").to_string();
        let mut out = Vec::new();
        for e in walkdir::WalkDir::new(&root).follow_links(false).into_iter().filter_map(Result::ok) {
            if !e.file_type().is_file() || !MOD_EXTS.contains(&ext_of(e.path()).as_str()) {
                continue;
            }
            let rel = e.path().strip_prefix(&root).unwrap_or(e.path());
            let rel = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
            if let Ok(meta) = e.metadata() {
                out.push(Entry {
                    path: format!("{root_name}/{rel}"),
                    abs: e.path().to_string_lossy().to_string(),
                    size: meta.len(),
                    mtime: mtime_ms(&meta),
                });
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- reading

/// Return `len` bytes from `start` as a raw ArrayBuffer (used to read package headers and indexes).
#[tauri::command]
async fn read_range(path: String, start: u64, len: u64) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut f = File::open(&path).map_err(|e| e.to_string())?;
        f.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
        let mut buf = Vec::with_capacity(len.min(256 * 1024 * 1024) as usize);
        f.take(len).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(buf))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn sha256_file(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut f = File::open(&path).map_err(|e| e.to_string())?;
        let mut h = Sha256::new();
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let n = f.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
        }
        Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- quarantine

#[derive(Serialize)]
struct MoveResult {
    rel: String,
    ok: bool,
    dest: Option<String>,
    error: Option<String>,
}

/// Move each relative path from `from_root` to `to_root`, keeping subfolders. Never deletes anything.
#[tauri::command]
async fn move_files(from_root: String, to_root: String, rels: Vec<String>) -> Vec<MoveResult> {
    tauri::async_runtime::spawn_blocking(move || {
        rels.into_iter()
            .map(|rel| {
                let res = safe_rel(&rel).and_then(|r| {
                    let src = Path::new(&from_root).join(&r);
                    if !src.is_file() {
                        return Err("Not found".to_string());
                    }
                    let dst = free_name(&Path::new(&to_root).join(&r));
                    move_file(&src, &dst).map_err(|e| e.to_string())?;
                    Ok(dst)
                });
                match res {
                    Ok(dst) => MoveResult { rel, ok: true, dest: Some(dst.to_string_lossy().to_string()), error: None },
                    Err(e) => MoveResult { rel, ok: false, dest: None, error: Some(e) },
                }
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

// ---------------------------------------------------------------- updates

/// Names of mod files inside a downloaded .zip (to match it against your mods).
fn zip_entries_impl(path: String) -> Result<Vec<String>, String> {
    let f = File::open(&path).map_err(|e| e.to_string())?;
    let mut z = zip::ZipArchive::new(f).map_err(|e| format!("Can't open zip: {e}"))?;
    let mut names = Vec::new();
    for i in 0..z.len() {
        if let Ok(e) = z.by_index(i) {
            if let Some(p) = e.enclosed_name() {
                if INSTALL_EXTS.contains(&ext_of(&p).as_str()) {
                    if let Some(n) = p.file_name() {
                        names.push(n.to_string_lossy().to_string());
                    }
                }
            }
        }
    }
    Ok(names)
}

/// Install a downloaded update into `dest_rel` (a folder path relative to `mods_root`, "" = top of Mods).
/// .package/.ts4script files are copied; .zip files have their mod files extracted.
/// The download itself is left in place.
#[tauri::command]
async fn install_update(src: String, mods_root: String, dest_rel: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = fs::canonicalize(&mods_root).map_err(|e| format!("Mods folder: {e}"))?;
        let dest_dir = if dest_rel.is_empty() { root.clone() } else { root.join(safe_rel(&dest_rel)?) };
        fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
        let dest = fs::canonicalize(&dest_dir).map_err(|e| e.to_string())?;
        if !dest.starts_with(&root) {
            return Err("Destination is outside your Mods folder".into());
        }
        let src = PathBuf::from(&src);
        let mut installed = Vec::new();
        match ext_of(&src).as_str() {
            "package" | "ts4script" => {
                let to = dest.join(src.file_name().ok_or("Bad file name")?);
                fs::copy(&src, &to).map_err(|e| e.to_string())?;
                installed.push(to.to_string_lossy().to_string());
            }
            "zip" => {
                let f = File::open(&src).map_err(|e| e.to_string())?;
                let mut z = zip::ZipArchive::new(f).map_err(|e| format!("Can't open zip: {e}"))?;
                for i in 0..z.len() {
                    let mut e = z.by_index(i).map_err(|e| e.to_string())?;
                    // enclosed_name() rejects "../" tricks; only the file name is used (folders are flattened).
                    let Some(name) = e.enclosed_name().and_then(|p| p.file_name().map(|n| n.to_owned())) else { continue };
                    if !e.is_file() || !INSTALL_EXTS.contains(&ext_of(Path::new(&name)).as_str()) {
                        continue;
                    }
                    let to = dest.join(&name);
                    let mut out = File::create(&to).map_err(|e| e.to_string())?;
                    io::copy(&mut e, &mut out).map_err(|e| e.to_string())?;
                    installed.push(to.to_string_lossy().to_string());
                }
                if installed.is_empty() {
                    return Err("No .package or .ts4script files inside this zip".into());
                }
            }
            "rar" | "7z" => return Err("Extract this .rar/.7z with 7-Zip or WinRAR first, then use the extracted file".into()),
            _ => return Err("Not a mod file".into()),
        }
        Ok(installed)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, Clone)]
struct Download {
    path: String,
    name: String,
    size: u64,
    mtime: f64,
}

/// Mod-type files in the Downloads folder changed within the last `days` days.
fn recent_downloads_impl(dir: String, days: u64) -> Vec<Download> {
    let cutoff = std::time::SystemTime::now()
        .checked_sub(Duration::from_secs(days * 86_400))
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);
    let mut out: Vec<Download> = walkdir::WalkDir::new(&dir)
        .max_depth(2)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file() && MOD_EXTS.contains(&ext_of(e.path()).as_str()))
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            let mt = mtime_ms(&m);
            (mt >= cutoff && !cloud_only(&m)).then(|| Download {
                path: e.path().to_string_lossy().to_string(),
                name: e.file_name().to_string_lossy().to_string(),
                size: m.len(),
                mtime: mt,
            })
        })
        .collect();
    out.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap_or(std::cmp::Ordering::Equal));
    out.truncate(300); // newest 300 is plenty
    out
}

/// The game's error logs (lastException*.txt, lastUIException*.txt) in the folder above Mods, newest first.
fn list_logs_impl(mods_root: String) -> Vec<Download> {
    let Some(dir) = Path::new(&mods_root).parent() else { return Vec::new() };
    let mut out: Vec<Download> = fs::read_dir(dir)
        .map(|rd| rd.filter_map(Result::ok).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();
            if !(lower.starts_with("lastexception") || lower.starts_with("lastuiexception")) || !lower.ends_with(".txt") {
                return None;
            }
            let m = e.metadata().ok()?;
            Some(Download { path: e.path().to_string_lossy().to_string(), name, size: m.len(), mtime: mtime_ms(&m) })
        })
        .collect();
    out.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap_or(std::cmp::Ordering::Equal));
    out.truncate(300);
    out
}

#[derive(Default)]
struct WatchState {
    watchers: Mutex<Vec<notify::RecommendedWatcher>>,
    seen: Mutex<HashSet<String>>,
}

fn is_log_name(p: &Path) -> bool {
    let n = p.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    (n.starts_with("lastexception") || n.starts_with("lastuiexception")) && n.ends_with(".txt")
}

/// Watch `dir` (not its subfolders). For each matching file that is created or changed, wait until it stops
/// growing, then emit `event` with the file's details. Used for Downloads and for the game's error logs.
fn start_watch(app: &AppHandle, dir: &Path, matches: fn(&Path) -> bool, event: &'static str) -> Result<(), String> {
    use notify::{EventKind, RecursiveMode, Watcher};
    let handle = app.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(ev) = res else { return };
        if !matches!(ev.kind, EventKind::Create(_) | EventKind::Modify(_)) {
            return;
        }
        for p in ev.paths {
            if !matches(&p) {
                continue;
            }
            let key = format!("{event}|{}", p.to_string_lossy());
            if !handle.state::<WatchState>().seen.lock().map(|mut s| s.insert(key.clone())).unwrap_or(false) {
                continue; // already waiting on this file
            }
            let h = handle.clone();
            // Wait until the size stops changing, so a half-written file is never handed over.
            std::thread::spawn(move || {
                let mut last = u64::MAX;
                for _ in 0..240 {
                    std::thread::sleep(Duration::from_millis(1500));
                    let Ok(m) = fs::metadata(&p) else { break };
                    if m.len() == last && m.len() > 0 {
                        let _ = h.emit(event, Download {
                            path: p.to_string_lossy().to_string(),
                            name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                            size: m.len(),
                            mtime: mtime_ms(&m),
                        });
                        break;
                    }
                    last = m.len();
                }
                if let Ok(mut s) = h.state::<WatchState>().seen.lock() {
                    s.remove(&key); // report again if it changes later
                }
            });
        }
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(dir, RecursiveMode::NonRecursive).map_err(|e| e.to_string())?;
    app.state::<WatchState>().watchers.lock().map_err(|e| e.to_string())?.push(watcher);
    Ok(())
}

/// Emit "download-ready" once a new mod file has finished downloading.
#[tauri::command]
fn watch_downloads(app: AppHandle, dir: String) -> Result<(), String> {
    start_watch(&app, Path::new(&dir), |p| MOD_EXTS.contains(&ext_of(p).as_str()), "download-ready")
}

/// Emit "log-updated" whenever the game writes to an error log (while you play).
#[tauri::command]
fn watch_logs(app: AppHandle, mods_root: String) -> Result<(), String> {
    let dir = Path::new(&mods_root).parent().ok_or("No folder above Mods")?.to_path_buf();
    start_watch(&app, &dir, is_log_name, "log-updated")
}

/// Lots, rooms and households saved to the Library: .trayitem and .blueprint files in the Tray folder next to Mods.
fn list_tray_impl(mods_root: String) -> Vec<Download> {
    let Some(dir) = Path::new(&mods_root).parent().map(|p| p.join("Tray")) else { return Vec::new() };
    fs::read_dir(&dir)
        .map(|rd| rd.filter_map(Result::ok).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|e| {
            let p = e.path();
            if !matches!(ext_of(&p).as_str(), "trayitem" | "blueprint") {
                return None;
            }
            let m = e.metadata().ok()?;
            Some(Download { path: p.to_string_lossy().to_string(), name: e.file_name().to_string_lossy().to_string(), size: m.len(), mtime: mtime_ms(&m) })
        })
        .collect()
}

/// Holding folder for mods switched off by the app: next to Mods, so the game never loads it.
#[tauri::command]
fn holding_dir(mods_root: String, part: String) -> Result<String, String> {
    let base = Path::new(&mods_root).parent().ok_or("No folder above Mods")?;
    let part = safe_rel(&part)?;
    Ok(base.join("Mods_Disabled_by_Scanner").join(part).to_string_lossy().to_string())
}

/// Delete the game's thumbnail cache (the game rebuilds it). Returns true if a file was removed.
fn clear_cache_impl(mods_root: String) -> Result<bool, String> {
    let base = Path::new(&mods_root).parent().ok_or("No folder above Mods")?;
    let f = base.join("localthumbcache.package");
    if f.is_file() {
        fs::remove_file(&f).map_err(|e| format!("Couldn't delete the cache (is the game open?): {e}"))?;
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
async fn zip_entries(path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || zip_entries_impl(path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn recent_downloads(dir: String, days: u64) -> Result<Vec<Download>, String> {
    tauri::async_runtime::spawn_blocking(move || recent_downloads_impl(dir, days)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_logs(mods_root: String) -> Result<Vec<Download>, String> {
    tauri::async_runtime::spawn_blocking(move || list_logs_impl(mods_root)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_tray(mods_root: String) -> Result<Vec<Download>, String> {
    tauri::async_runtime::spawn_blocking(move || list_tray_impl(mods_root)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn clear_cache(mods_root: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || clear_cache_impl(mods_root)).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- object search

/// EA's RefPack (QFS) decompression, used by some package resources.
fn refpack(src: &[u8]) -> Option<Vec<u8>> {
    let big = src.first()? & 0x80 != 0;
    let mut p = 2usize;
    let mut size = 0usize;
    for _ in 0..(if big { 4 } else { 3 }) {
        size = size * 256 + *src.get(p)? as usize;
        p += 1;
    }
    let mut out = Vec::with_capacity(size.min(64 << 20));
    while p < src.len() && out.len() < size {
        let b0 = src[p] as usize;
        p += 1;
        let (plain, copy, off);
        if b0 < 0x80 {
            let b1 = *src.get(p)? as usize; p += 1;
            plain = b0 & 3; copy = ((b0 & 0x1C) >> 2) + 3; off = ((b0 & 0x60) << 3) + b1 + 1;
        } else if b0 < 0xC0 {
            let (b1, b2) = (*src.get(p)? as usize, *src.get(p + 1)? as usize); p += 2;
            plain = (b1 & 0xC0) >> 6; copy = (b0 & 0x3F) + 4; off = ((b1 & 0x3F) << 8) + b2 + 1;
        } else if b0 < 0xE0 {
            let (b1, b2, b3) = (*src.get(p)? as usize, *src.get(p + 1)? as usize, *src.get(p + 2)? as usize); p += 3;
            plain = b0 & 3; copy = ((b0 & 0x0C) << 6) + b3 + 5; off = ((b0 & 0x10) << 12) + (b1 << 8) + b2 + 1;
        } else if b0 < 0xFC {
            plain = ((b0 & 0x1F) << 2) + 4; copy = 0; off = 0;
        } else {
            plain = b0 & 3; copy = 0; off = 0;
        }
        out.extend_from_slice(src.get(p..p + plain)?);
        p += plain;
        for _ in 0..copy {
            let v = *out.get(out.len().checked_sub(off)?)?;
            out.push(v);
        }
        if b0 >= 0xFC { break; }
    }
    Some(out)
}

#[derive(serde::Deserialize)]
struct SearchFile {
    path: String,
    entries: Vec<(u64, u32, u16)>, // (position, stored size, compression)
}

/// Find which files mention each object name inside their object definitions/tuning.
/// Returns, for each name, the indexes (into `files`) of the files that contain it.
fn find_names_impl(files: &[SearchFile], names: &[String]) -> Vec<Vec<usize>> {
    let pats: Vec<&[u8]> = names.iter().map(|n| n.as_bytes()).collect();
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let mut hits = vec![Vec::new(); names.len()];
    for (fi, f) in files.iter().enumerate() {
        let Ok(mut fh) = File::open(&f.path) else { continue };
        if fh.metadata().map(|m| cloud_only(&m)).unwrap_or(false) { continue; }
        let mut found = vec![false; names.len()];
        for &(pos, size, comp) in &f.entries {
            let mut raw = vec![0u8; size as usize];
            if fh.seek(SeekFrom::Start(pos)).is_err() || fh.read_exact(&mut raw).is_err() { continue; }
            let data = match comp {
                0 => Some(raw),
                0x5A42 => { let mut d = Vec::new(); flate2::read::ZlibDecoder::new(&raw[..]).read_to_end(&mut d).ok().map(|_| d) }
                0xFFFF | 0xFFFE => refpack(&raw),
                _ => None,
            };
            let Some(d) = data else { continue };
            for (ni, p) in pats.iter().enumerate() {
                if found[ni] || p.is_empty() || d.len() < p.len() { continue; }
                found[ni] = d.windows(p.len()).enumerate().any(|(i, w)| w == *p
                    && (i == 0 || !word(d[i - 1]))
                    && d.get(i + p.len()).map_or(true, |&c| !word(c)));
            }
        }
        for (ni, &yes) in found.iter().enumerate() { if yes { hits[ni].push(fi); } }
    }
    hits
}

#[tauri::command]
async fn find_names(files: Vec<SearchFile>, names: Vec<String>) -> Result<Vec<Vec<usize>>, String> {
    tauri::async_runtime::spawn_blocking(move || find_names_impl(&files, &names)).await.map_err(|e| e.to_string())
}

/// Is The Sims 4 running? It only reads the Mods folder when it starts, so test rounds need a full restart.
fn game_running_impl() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        return std::process::Command::new("tasklist")
            .args(["/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_ascii_lowercase().contains("\"ts4_"))
            .unwrap_or(false);
    }
    #[cfg(not(windows))]
    false
}

#[tauri::command]
async fn game_running() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(game_running_impl).await.map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(WatchState::default())
        .invoke_handler(tauri::generate_handler![
            default_dirs,
            quarantine_dir,
            holding_dir,
            list_files,
            read_range,
            sha256_file,
            move_files,
            zip_entries,
            install_update,
            recent_downloads,
            list_logs,
            list_tray,
            find_names,
            game_running,
            clear_cache,
            watch_downloads,
            watch_logs
        ])
        .run(tauri::generate_context!())
        .expect("error while running Sims 4 Mod Scanner");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("s4ms_test_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn holding_folder_and_cache_stay_next_to_mods() {
        let d = tmp("hold");
        let mods = d.join("The Sims 4").join("Mods");
        fs::create_dir_all(&mods).unwrap();
        let m = mods.to_string_lossy().to_string();
        let h = holding_dir(m.clone(), "ScriptsOff".into()).unwrap();
        assert_eq!(PathBuf::from(h), d.join("The Sims 4").join("Mods_Disabled_by_Scanner").join("ScriptsOff"));
        assert!(holding_dir(m.clone(), "../x".into()).is_err());
        assert!(!clear_cache_impl(m.clone()).unwrap());
        fs::write(d.join("The Sims 4").join("localthumbcache.package"), b"c").unwrap();
        assert!(clear_cache_impl(m).unwrap() && !d.join("The Sims 4").join("localthumbcache.package").exists());
        assert!(is_log_name(Path::new("lastException_123.txt")) && is_log_name(Path::new("lastUIException.txt")));
        assert!(!is_log_name(Path::new("lastException.html")) && !is_log_name(Path::new("notes.txt")));
    }

    #[test]
    fn finds_object_names_in_compressed_resources() {
        use std::io::Write;
        let d = tmp("names");
        let p = d.join("x.package");
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        z.write_all(b"..object_bedDoubleC_01..").unwrap();
        let zl = z.finish().unwrap();
        let rp = [0x10u8, 0xFB, 0, 0, 10, 0x0F, 2, 97, 98, 99, 0xFD, 88]; // "abcabcabcX"
        let mut bytes = b"object_lampX_1 plain".to_vec();
        let (zpos, rpos) = (bytes.len() as u64, (bytes.len() + zl.len()) as u64);
        bytes.extend_from_slice(&zl);
        bytes.extend_from_slice(&rp);
        fs::write(&p, &bytes).unwrap();
        let files = vec![SearchFile { path: p.to_string_lossy().into(), entries: vec![(0, 20, 0), (zpos, zl.len() as u32, 0x5A42), (rpos, rp.len() as u32, 0xFFFF)] }];
        let names = vec!["object_bedDoubleC_01".to_string(), "object_lampX".to_string(), "abcabcabcX".to_string(), "missing".to_string()];
        let h = find_names_impl(&files, &names);
        assert_eq!(h, vec![vec![0], vec![], vec![0], vec![]]); // "object_lampX" must not match "object_lampX_1"
    }

    #[test]
    fn rejects_unsafe_relative_paths() {
        assert!(safe_rel("CC/Hair/x.package").is_ok());
        assert!(safe_rel("../x.package").is_err());
        assert!(safe_rel("CC/../../x.package").is_err());
        assert!(safe_rel("/etc/passwd").is_err());
        assert!(safe_rel("").is_err());
    }

    #[test]
    fn moves_keep_subfolders_and_never_overwrite() {
        let d = tmp("move");
        let (mods, q) = (d.join("Mods"), d.join("Q"));
        fs::create_dir_all(mods.join("CC/Hair")).unwrap();
        fs::write(mods.join("CC/Hair/a.package"), b"new").unwrap();
        fs::create_dir_all(q.join("CC/Hair")).unwrap();
        fs::write(q.join("CC/Hair/a.package"), b"old").unwrap();
        let res = tauri::async_runtime::block_on(move_files(
            mods.to_string_lossy().into(), q.to_string_lossy().into(),
            vec!["CC/Hair/a.package".into(), "missing.package".into(), "../escape.package".into()]));
        assert!(res[0].ok && !mods.join("CC/Hair/a.package").exists());
        assert_eq!(fs::read(q.join("CC/Hair/a (2).package")).unwrap(), b"new");
        assert_eq!(fs::read(q.join("CC/Hair/a.package")).unwrap(), b"old");
        assert!(!res[1].ok && !res[2].ok);
    }

    #[test]
    fn installs_zip_contents_safely() {
        let d = tmp("zip");
        let mods = d.join("Mods");
        fs::create_dir_all(mods.join("Gameplay")).unwrap();
        let zp = d.join("update.zip");
        {
            let mut z = zip::ZipWriter::new(File::create(&zp).unwrap());
            let o = zip::write::SimpleFileOptions::default();
            z.start_file("Folder/mod_v2.package", o).unwrap(); z.write_all(b"pkg").unwrap();
            z.start_file("../../evil.package", o).unwrap(); z.write_all(b"bad").unwrap();
            z.start_file("readme.txt", o).unwrap(); z.write_all(b"hi").unwrap();
            z.finish().unwrap();
        }
        assert_eq!(zip_entries_impl(zp.to_string_lossy().into()).unwrap(), vec!["mod_v2.package".to_string()]);
        let out = tauri::async_runtime::block_on(install_update(
            zp.to_string_lossy().into(), mods.to_string_lossy().into(), "Gameplay".into())).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(fs::read(mods.join("Gameplay/mod_v2.package")).unwrap(), b"pkg");
        assert!(!d.join("evil.package").exists() && !mods.join("evil.package").exists());
        // refuses to install outside the Mods folder
        assert!(tauri::async_runtime::block_on(install_update(
            zp.to_string_lossy().into(), mods.to_string_lossy().into(), "../Elsewhere".into())).is_err());
    }
}
