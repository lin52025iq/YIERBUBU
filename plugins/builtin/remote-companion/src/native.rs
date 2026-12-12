use serde::{Deserialize, Serialize};

pub(crate) const PLUGIN_ID: &str = "yierbubu.remote-companion";

const CHARACTER_GAP_RANGE: std::ops::RangeInclusive<i16> = -15..=35;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CompanionDefaults {
    schema_version: u32,
    default_server_url: String,
    configuration_url: String,
}

impl CompanionDefaults {
    pub(crate) fn read(bytes: &[u8]) -> Option<Self> {
        if bytes.len() > 64 * 1024 {
            return None;
        }
        let config: Self = serde_json::from_slice(bytes).ok()?;
        fn valid_url(value: &str, scheme: &str) -> bool {
            value.len() <= 2048
                && tauri::Url::parse(value).is_ok_and(|url| {
                    url.scheme() == scheme
                        && url.host_str().is_some()
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.query().is_none()
                        && url.fragment().is_none()
                })
        }
        (config.schema_version == 1
            && valid_url(&config.default_server_url, "wss")
            && valid_url(&config.configuration_url, "https"))
        .then_some(config)
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoteDisplayMode {
    Both,
    Local,
    Remote,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteSettings {
    enabled: bool,
    server_url: String,
    room_id: String,
    room_key: String,
    client_id: String,
    dnd: bool,
    show_remote_badge: bool,
    show_remote: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    display_mode: Option<RemoteDisplayMode>,
    character_gap_percent: i16,
}

impl Default for RemoteSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            server_url: String::new(),
            room_id: String::new(),
            room_key: String::new(),
            client_id: String::new(),
            dnd: false,
            show_remote_badge: true,
            show_remote: true,
            display_mode: None,
            character_gap_percent: 0,
        }
    }
}

impl RemoteSettings {
    fn shows_both(&self) -> bool {
        // 沿用旧版的显示伙伴开关，未开启联机时窗口保持单角色尺寸。
        self.enabled
            && self
                .display_mode
                .map_or(self.show_remote, |mode| mode == RemoteDisplayMode::Both)
    }

    pub(crate) fn window_width_percent(&self) -> i16 {
        if self.shows_both() {
            200 + self.character_gap_percent
        } else {
            100
        }
    }

    pub(crate) fn with_saved_display(mut self, current: &Self) -> Self {
        // 保存配对或切换免打扰时，保留独立保存的显示偏好。
        self.character_gap_percent = current.character_gap_percent;
        if current.display_mode.is_some() {
            self.display_mode = current.display_mode;
            self.show_remote = current.show_remote;
        }
        self
    }

    pub(crate) fn with_display_mode(&self, mode: RemoteDisplayMode) -> Self {
        Self {
            display_mode: Some(mode),
            show_remote: mode != RemoteDisplayMode::Local,
            ..self.clone()
        }
    }

    pub(crate) fn validate_gap(percent: i16) -> Result<i16, String> {
        CHARACTER_GAP_RANGE
            .contains(&percent)
            .then_some(percent)
            .ok_or_else(|| "角色间距超出范围".into())
    }

    pub(crate) fn with_gap(&self, gap: i16) -> Self {
        Self {
            character_gap_percent: gap,
            ..self.clone()
        }
    }

    pub(crate) fn valid(&self) -> bool {
        fn token(value: &str, min: usize, max: usize) -> bool {
            (min..=max).contains(&value.len())
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        }
        if self.server_url.len() > 2048
            || self.room_id.len() > 64
            || self.room_key.len() > 128
            || self.client_id.len() > 128
        {
            return false;
        }
        if !self.enabled {
            return true;
        }
        let Ok(url) = tauri::Url::parse(&self.server_url) else {
            return false;
        };
        let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        (url.scheme() == "wss" || (url.scheme() == "ws" && loopback))
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && token(&self.room_id, 8, 64)
            && token(&self.room_key, 16, 128)
            && token(&self.client_id, 16, 128)
    }
}

pub(crate) fn read_remote_settings<'de, D>(deserializer: D) -> Result<RemoteSettings, D::Error>
where
    D: serde::Deserializer<'de>,
{
    // 远程配置损坏时仅重置联机设置，保留旧版角色、位置和透明度。
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value::<RemoteSettings>(value)
        .ok()
        .filter(RemoteSettings::valid)
        .map(|mut remote| {
            remote.character_gap_percent = remote
                .character_gap_percent
                .clamp(*CHARACTER_GAP_RANGE.start(), *CHARACTER_GAP_RANGE.end());
            remote
        })
        .unwrap_or_default())
}

pub(crate) fn valid_status(status: &str) -> bool {
    matches!(
        status,
        "off"
            | "connecting"
            | "waiting"
            | "online"
            | "reconnecting"
            | "authFailed"
            | "full"
            | "unavailable"
    )
}
