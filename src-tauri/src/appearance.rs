use std::{fs, io, path::PathBuf, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CharacterId {
    Yier,
    Bubu,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PillowPlacement {
    dx: i16,
    dy: i16,
    scale: u16,
    rotation_deg: i16,
}

impl PillowPlacement {
    pub(crate) fn valid(self) -> bool {
        (-80..=80).contains(&self.dx)
            && (-60..=60).contains(&self.dy)
            && (50..=150).contains(&self.scale)
            && (-45..=45).contains(&self.rotation_deg)
    }
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct PillowSettings {
    enabled: bool,
    placement: Option<PillowPlacement>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
struct Pillows {
    yier: PillowSettings,
    bubu: PillowSettings,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppearanceSettings {
    schema_version: u32,
    pillows: Pillows,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            schema_version: 1,
            pillows: Pillows::default(),
        }
    }
}

pub(crate) struct AppearanceStore {
    path: PathBuf,
    current: Mutex<AppearanceSettings>,
    writable: bool,
}

impl AppearanceStore {
    pub(crate) fn load(path: PathBuf) -> Self {
        let mut current = AppearanceSettings::default();
        let writable = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<serde_json::Value>(&bytes) {
                Ok(data) if data["schemaVersion"].as_u64() == Some(1) => {
                    // 逐角色读取，坏掉的一条微调不会清空另一个角色的设置。
                    for (name, pillow) in [
                        ("yier", &mut current.pillows.yier),
                        ("bubu", &mut current.pillows.bubu),
                    ] {
                        let entry = &data["pillows"][name];
                        pillow.enabled = entry["enabled"].as_bool().unwrap_or(false);
                        pillow.placement =
                            serde_json::from_value::<PillowPlacement>(entry["placement"].clone())
                                .ok()
                                .filter(|placement| placement.valid());
                    }
                    true
                }
                // 未来版本和损坏文件使用安全默认值启动，并保留文件供恢复。
                _ => false,
            },
            Err(error) => error.kind() == io::ErrorKind::NotFound,
        };
        Self {
            path,
            current: Mutex::new(current),
            writable,
        }
    }

    fn save(&self, settings: &AppearanceSettings) -> io::Result<()> {
        if let Some(directory) = self.path.parent() {
            fs::create_dir_all(directory)?;
        }
        let temp = self
            .path
            .with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&temp, serde_json::to_vec(settings)?)?;
        fs::rename(&temp, &self.path)
    }
}

#[tauri::command]
pub(crate) fn get_appearance(store: State<'_, AppearanceStore>) -> AppearanceSettings {
    store.current.lock().unwrap().clone()
}

#[tauri::command]
pub(crate) fn save_pillow(
    app: AppHandle,
    store: State<'_, AppearanceStore>,
    character: CharacterId,
    pillow: PillowSettings,
) -> Result<AppearanceSettings, String> {
    if !store.writable {
        return Err("外观配置无法读取或版本不受支持，原文件已保留。".into());
    }
    if pillow.placement.is_some_and(|placement| !placement.valid()) {
        return Err("请检查枕头微调范围。".into());
    }
    // 保存成功后才发布新状态。并行保存不同角色时从最新状态合并。
    let mut current = store.current.lock().unwrap();
    let mut next = current.clone();
    match character {
        CharacterId::Yier => next.pillows.yier = pillow,
        CharacterId::Bubu => next.pillows.bubu = pillow,
    }
    store
        .save(&next)
        .map_err(|error| format!("保存枕头设置失败：{error}"))?;
    *current = next.clone();
    let _ = app.emit("pet-appearance", &next);
    Ok(next)
}
