use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{async_runtime, AppHandle, Emitter, Manager, State, WebviewWindowBuilder};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::desktop::{self, Desktop, UpdateMode};

const CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const AUTO_CHECK_DELAY: Duration = Duration::from_secs(3);
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(60);
const CHECK_FAILED_MESSAGE: &str = "检查更新失败，请检查网络后重试";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdatePhase {
    Available,
    Downloading,
    Installing,
    Error,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePromptState {
    pub current_version: String,
    pub version: String,
    pub notes: String,
    pub allow_ignore_version: bool,
    pub phase: UpdatePhase,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ManualCheckResult {
    UpToDate,
    Available { version: String },
    Failed { message: String },
}

struct PendingUpdate {
    update: Update,
    prompt: UpdatePromptState,
}

#[derive(Default)]
pub struct UpdaterManager {
    pending: Mutex<Option<PendingUpdate>>,
    window_lock: Mutex<()>,
    check_lock: tokio::sync::Mutex<()>,
}

impl UpdaterManager {
    fn prompt_snapshot(&self) -> Option<UpdatePromptState> {
        self.pending
            .lock()
            .unwrap()
            .as_ref()
            .map(|entry| entry.prompt.clone())
    }

    fn is_busy(&self) -> bool {
        self.pending.lock().unwrap().as_ref().is_some_and(|entry| {
            matches!(
                entry.prompt.phase,
                UpdatePhase::Downloading | UpdatePhase::Installing
            )
        })
    }
}

pub fn normalize_version(version: &str) -> &str {
    let trimmed = version.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
}

fn should_skip_auto_update(target_version: &str, ignored_version: Option<&str>) -> bool {
    ignored_version.is_some_and(|ignored| {
        normalize_version(ignored).eq_ignore_ascii_case(normalize_version(target_version))
    })
}

async fn check_github_release(app: &AppHandle) -> Result<Option<Update>, String> {
    let configured = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(|key| key.as_str())
        .is_some_and(|key| !key.trim().is_empty());
    // 开发构建可以没有自己的更新公钥，避免向用户提供无法验证的更新。
    if !configured {
        return Err("此安装包未配置更新签名，请从 GitHub Releases 下载新版。".into());
    }
    let builder = app.updater_builder().timeout(CHECK_TIMEOUT);
    #[cfg(windows)]
    let builder = {
        let app_handle = app.clone();
        builder.on_before_exit(move || {
            desktop::prepare_for_update_exit(&app_handle);
            app_handle.cleanup_before_exit();
        })
    };
    let updater = builder.build().map_err(|error| error.to_string())?;
    match tokio::time::timeout(CHECK_TIMEOUT, updater.check()).await {
        Ok(Ok(update)) => Ok(update),
        Ok(Err(error)) => {
            eprintln!("GitHub update check failed: {error}");
            Err(CHECK_FAILED_MESSAGE.into())
        }
        Err(_) => Err(CHECK_FAILED_MESSAGE.into()),
    }
}

fn emit_update_state(app: &AppHandle, state: &UpdatePromptState) {
    if let Some(window) = app.get_webview_window("update") {
        let _ = window.emit("update-state", state);
    }
}

fn show_update_window(app: &AppHandle) -> tauri::Result<()> {
    let manager = app.state::<UpdaterManager>();
    let _opening = manager.window_lock.lock().unwrap();
    if let Some(window) = app.get_webview_window("update") {
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }

    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "update")
        .expect("desktop update window is configured");
    let window = WebviewWindowBuilder::from_config(app, config)?.build()?;
    window.show()?;
    window.set_focus()
}

fn close_update_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("update") {
        let _ = window.close();
    }
}

pub fn schedule_startup_check(app: &AppHandle) {
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    if desktop.update_mode() != UpdateMode::Auto {
        return;
    }

    let app = app.clone();
    async_runtime::spawn(async move {
        tokio::time::sleep(AUTO_CHECK_DELAY).await;
        let Some(desktop) = app.try_state::<Desktop>() else {
            return;
        };
        if desktop.update_mode() != UpdateMode::Auto {
            return;
        }
        let manager = app.state::<UpdaterManager>();
        let Ok(_guard) = manager.check_lock.try_lock() else {
            return;
        };
        if manager.is_busy() {
            return;
        }
        let Ok(Some(update)) = check_github_release(&app).await else {
            return;
        };

        let ignored = desktop.ignored_update_version();
        if should_skip_auto_update(&update.version, ignored.as_deref()) {
            return;
        }

        let prompt = UpdatePromptState {
            current_version: update.current_version.clone(),
            version: update.version.clone(),
            notes: update.body.clone().unwrap_or_default(),
            allow_ignore_version: true,
            phase: UpdatePhase::Available,
            downloaded: 0,
            total: None,
            error: None,
        };
        {
            let mut pending = manager.pending.lock().unwrap();
            *pending = Some(PendingUpdate {
                update,
                prompt: prompt.clone(),
            });
        }
        emit_update_state(&app, &prompt);
        let handle = app.clone();
        let _ = async_runtime::spawn_blocking(move || show_update_window(&handle)).await;
    });
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> ManualCheckResult {
    let manager = app.state::<UpdaterManager>();
    let _guard = manager.check_lock.lock().await;

    if let Some(existing) = manager.prompt_snapshot() {
        if matches!(
            existing.phase,
            UpdatePhase::Downloading | UpdatePhase::Installing
        ) {
            let handle = app.clone();
            let _ = async_runtime::spawn_blocking(move || show_update_window(&handle)).await;
            return ManualCheckResult::Available {
                version: existing.version,
            };
        }
    }

    match check_github_release(&app).await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            let prompt = UpdatePromptState {
                current_version: update.current_version.clone(),
                version: version.clone(),
                notes: update.body.clone().unwrap_or_default(),
                allow_ignore_version: false,
                phase: UpdatePhase::Available,
                downloaded: 0,
                total: None,
                error: None,
            };
            {
                let mut pending = manager.pending.lock().unwrap();
                *pending = Some(PendingUpdate {
                    update,
                    prompt: prompt.clone(),
                });
            }
            emit_update_state(&app, &prompt);
            let handle = app.clone();
            if let Err(error) = async_runtime::spawn_blocking(move || show_update_window(&handle))
                .await
                .map_err(|error| error.to_string())
                .and_then(|result| result.map_err(|error| error.to_string()))
            {
                eprintln!("failed to open update window: {error}");
            }
            ManualCheckResult::Available { version }
        }
        Ok(None) => ManualCheckResult::UpToDate,
        Err(message) => ManualCheckResult::Failed { message },
    }
}

#[tauri::command]
pub fn get_update_state(manager: State<'_, UpdaterManager>) -> Option<UpdatePromptState> {
    manager.prompt_snapshot()
}

#[tauri::command]
pub fn dismiss_update(app: AppHandle, manager: State<'_, UpdaterManager>) -> Result<(), String> {
    if manager.is_busy() {
        return Err("正在安装更新，请稍候".into());
    }
    *manager.pending.lock().unwrap() = None;
    close_update_window(&app);
    Ok(())
}

#[tauri::command]
pub fn ignore_current_update_version(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    manager: State<'_, UpdaterManager>,
) -> Result<(), String> {
    if manager.is_busy() {
        return Err("正在安装更新，请稍候".into());
    }
    let version = {
        let pending = manager.pending.lock().unwrap();
        let Some(entry) = pending.as_ref() else {
            close_update_window(&app);
            return Ok(());
        };
        if !entry.prompt.allow_ignore_version {
            return Err("当前弹窗不支持忽略版本".into());
        }
        normalize_version(&entry.prompt.version).to_string()
    };
    desktop.set_ignored_update_version(Some(version))?;
    *manager.pending.lock().unwrap() = None;
    close_update_window(&app);
    Ok(())
}

async fn download_update_bytes(app: &AppHandle, update: &Update) -> Result<Vec<u8>, String> {
    let app_handle = app.clone();
    let downloaded = Arc::new(Mutex::new(0u64));
    let last_emit = Arc::new(Mutex::new(Instant::now() - PROGRESS_EMIT_INTERVAL));
    let downloaded_for_chunk = Arc::clone(&downloaded);
    let last_emit_for_chunk = Arc::clone(&last_emit);

    update
        .download(
            move |chunk_len, content_length| {
                let total_downloaded = {
                    let mut guard = downloaded_for_chunk.lock().unwrap();
                    *guard = guard.saturating_add(chunk_len as u64);
                    *guard
                };
                let should_emit = {
                    let mut last = last_emit_for_chunk.lock().unwrap();
                    let finished = content_length.is_some_and(|total| total_downloaded >= total);
                    if finished || last.elapsed() >= PROGRESS_EMIT_INTERVAL {
                        *last = Instant::now();
                        true
                    } else {
                        false
                    }
                };
                if should_emit {
                    let manager = app_handle.state::<UpdaterManager>();
                    let snapshot = {
                        let mut pending = manager.pending.lock().unwrap();
                        if let Some(entry) = pending.as_mut() {
                            entry.prompt.phase = UpdatePhase::Downloading;
                            entry.prompt.downloaded = total_downloaded;
                            entry.prompt.total = content_length;
                            entry.prompt.error = None;
                            Some(entry.prompt.clone())
                        } else {
                            None
                        }
                    };
                    if let Some(state) = snapshot {
                        emit_update_state(&app_handle, &state);
                    }
                }
            },
            || {},
        )
        .await
        .map_err(|error| error.to_string())
}

fn update_prompt_phase(
    app: &AppHandle,
    phase: UpdatePhase,
    downloaded: Option<u64>,
    total: Option<Option<u64>>,
    error: Option<String>,
) {
    let manager = app.state::<UpdaterManager>();
    let snapshot = {
        let mut pending = manager.pending.lock().unwrap();
        if let Some(entry) = pending.as_mut() {
            entry.prompt.phase = phase;
            if let Some(value) = downloaded {
                entry.prompt.downloaded = value;
            }
            if let Some(value) = total {
                entry.prompt.total = value;
            }
            entry.prompt.error = error;
            Some(entry.prompt.clone())
        } else {
            None
        }
    };
    if let Some(state) = snapshot {
        emit_update_state(app, &state);
    }
}

#[tauri::command]
pub async fn install_pending_update(app: AppHandle) -> Result<(), String> {
    let update = {
        let manager = app.state::<UpdaterManager>();
        let mut pending = manager.pending.lock().unwrap();
        let Some(entry) = pending.as_mut() else {
            return Err("没有可安装的更新".into());
        };
        if matches!(
            entry.prompt.phase,
            UpdatePhase::Downloading | UpdatePhase::Installing
        ) {
            return Ok(());
        }
        entry.prompt.phase = UpdatePhase::Downloading;
        entry.prompt.downloaded = 0;
        entry.prompt.total = None;
        entry.prompt.error = None;
        let state = entry.prompt.clone();
        emit_update_state(&app, &state);
        entry.update.clone()
    };

    let bytes = match download_update_bytes(&app, &update).await {
        Ok(bytes) => bytes,
        Err(error) => {
            eprintln!("Update download failed: {error}");
            let message = "下载更新失败，请检查网络后重试。".to_string();
            update_prompt_phase(&app, UpdatePhase::Error, None, None, Some(message.clone()));
            return Err(message);
        }
    };

    update_prompt_phase(&app, UpdatePhase::Installing, None, None, None);
    desktop::flush_settings(&app);

    let install_result = async_runtime::spawn_blocking(move || update.install(bytes))
        .await
        .map_err(|error| error.to_string())
        .and_then(|result| result.map_err(|error| error.to_string()));

    match install_result {
        Ok(()) => {
            desktop::prepare_for_update_exit(&app);
            app.restart();
        }
        Err(error) => {
            eprintln!("Update installation failed: {error}");
            update_prompt_phase(
                &app,
                UpdatePhase::Error,
                None,
                None,
                Some("安装更新失败，请重试。".into()),
            );
            Err("安装更新失败，请重试。".into())
        }
    }
}

pub fn is_busy(app: &AppHandle) -> bool {
    app.try_state::<UpdaterManager>()
        .is_some_and(|manager| manager.is_busy())
}

pub fn on_update_window_destroyed(app: &AppHandle) {
    if let Some(manager) = app.try_state::<UpdaterManager>() {
        if !manager.is_busy() {
            *manager.pending.lock().unwrap() = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_version_prefix() {
        assert_eq!(normalize_version("v0.2.0"), "0.2.0");
        assert_eq!(normalize_version("V1.2.3"), "1.2.3");
        assert_eq!(normalize_version(" 0.2.0 "), "0.2.0");
    }

    #[test]
    fn skips_auto_update_only_for_exact_ignored_version() {
        assert!(should_skip_auto_update("0.2.0", Some("0.2.0")));
        assert!(should_skip_auto_update("v0.2.0", Some("0.2.0")));
        assert!(should_skip_auto_update("0.2.0", Some("v0.2.0")));
        assert!(!should_skip_auto_update("0.2.1", Some("0.2.0")));
        assert!(!should_skip_auto_update("0.2.0", None));
    }
}
