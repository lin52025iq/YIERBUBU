use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::{
    desktop::{Character, PetInteraction},
    remote_companion::{CompanionDefaults, PLUGIN_ID as REMOTE},
    sleep_props::{relative, relative_file, PngImage, SleepProps},
};

const BUILTIN: &str = "yierbubu.sleep-pillow";
const BUILTIN_MANIFEST: &[u8] = include_bytes!("../../plugins/builtin/sleep-pillow/plugin.json");
const BUILTIN_PROPS: &[u8] = include_bytes!("../../plugins/builtin/sleep-pillow/sleep-props.json");
const BUILTIN_IMAGE: &[u8] =
    include_bytes!("../../plugins/builtin/sleep-pillow/assets/sleep-pillow.png");
const YIER: &str = "yierbubu.character-yier";
const BUBU: &str = "yierbubu.character-bubu";
const ACTIONS: &str = "yierbubu.interactions";
const ACTIONS_MANIFEST: &[u8] = include_bytes!("../../plugins/builtin/interactions/plugin.json");
const BUILTIN_IDS: [&str; 5] = [BUILTIN, YIER, BUBU, REMOTE, ACTIONS];
const REGISTRY_SCHEMA: u32 = 14;

pub(crate) fn builtin_character_id(renderer: Character) -> &'static str {
    match renderer {
        Character::一二 => YIER,
        Character::布布 => BUBU,
    }
}

const MAX_PACKAGE: usize = 2 * 1024 * 1024;
const MAX_INSTALLATIONS: usize = 32;

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    schema_version: u32,
    id: String,
    name: String,
    description: String,
    version: String,
    api_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sleep_props: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kind: Option<PluginKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    activation_events: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    contributes: Option<Contributions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    permissions: Option<Vec<String>>,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum PluginKind {
    Builtin,
    Extension,
    User,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Contributions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sleep_props: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    character: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    remote_companion: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    configuration: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    actions: Option<String>,
}

fn read_config(root: &Path, manifest: &Manifest) -> Option<serde_json::Value> {
    let file = relative_file(root, Path::new(manifest.configuration()?))?;
    let bytes = read_small(&file).ok()?;
    if bytes.len() > 64 * 1024 {
        return None;
    }
    // 内置能力可以注册自己的校验器，宿主只发出已验证的 JSON 配置。
    let validators: [(&str, fn(&[u8]) -> Option<serde_json::Value>); 1] = [(REMOTE, |bytes| {
        serde_json::to_value(CompanionDefaults::read(bytes)?).ok()
    })];
    if let Some((_, validate)) = validators.iter().find(|(id, _)| *id == manifest.id) {
        return validate(&bytes);
    }
    let data: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    data.is_object().then_some(data)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ActionGroup {
    id: String,
    label: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ActionEasing {
    Smooth,
    Linear,
    Step,
}

#[derive(Clone, Deserialize, Serialize)]
struct ActionTrackPoint(
    u32,
    f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] Option<ActionEasing>,
);

fn valid_action_tracks(tracks: &BTreeMap<String, Vec<ActionTrackPoint>>, duration: u32) -> bool {
    !tracks.is_empty()
        && tracks.iter().all(|(channel, points)| {
            let bounds = match channel.as_str() {
                "headX" | "headY" | "bodyX" | "bodyY" => -24.0..=24.0,
                "headRotation" | "bodyRotation" => -30.0..=30.0,
                "leftPawX" | "rightPawX" => 0.0..=600.0,
                "leftPawY" | "rightPawY" => 0.0..=500.0,
                "leftPawReach" | "rightPawReach" | "eyeOpen" | "eyesOpacity" | "mouthOpacity"
                | "headOpacity" | "bodyOpacity" => 0.0..=1.0,
                _ => return false,
            };
            valid_action_track(points, duration, bounds)
        })
}

fn valid_action_track(
    points: &[ActionTrackPoint],
    duration: u32,
    bounds: std::ops::RangeInclusive<f64>,
) -> bool {
    (1..=64).contains(&points.len())
        && points.windows(2).all(|pair| pair[0].0 < pair[1].0)
        && points.last().is_some_and(|point| point.0 <= duration)
        && points.iter().all(|point| bounds.contains(&point.1))
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct ActionKeyframe {
    at_ms: Option<u32>,
    head_x: f64,
    head_y: f64,
    head_rotation: f64,
    body_x: f64,
    body_y: f64,
    body_rotation: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    left_paw_x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    left_paw_y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    right_paw_x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    right_paw_y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    left_paw_reach: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    right_paw_reach: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eye_open: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eyes_opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mouth_opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    head_opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    body_opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    easing: Option<ActionEasing>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ActionFacing {
    Left,
    Center,
    Right,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum ActionAnchor {
    Head,
    Scene,
    Body,
    LeftPaw,
    RightPaw,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActionVectorPath {
    d: String,
    fill: Option<String>,
    stroke: Option<String>,
    stroke_width: Option<f64>,
    clip: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActionLayerFrame {
    at_ms: u32,
    x: Option<f64>,
    y: Option<f64>,
    rotation: Option<f64>,
    scale_x: Option<f64>,
    scale_y: Option<f64>,
    opacity: Option<f64>,
    easing: Option<ActionEasing>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActionLayer {
    anchor: ActionAnchor,
    shape: String,
    keyframes: Vec<ActionLayerFrame>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(untagged)]
enum MotionValue {
    Number(f64),
    Toggle(bool),
    Label(String),
    Absent(()),
}

#[derive(Clone, Deserialize, Serialize)]
struct MotionPoint(
    u32,
    MotionValue,
    #[serde(default, skip_serializing_if = "Option::is_none")] Option<ActionEasing>,
);

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MotionLoop {
    start_ms: u32,
    duration_ms: u32,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ActionMotion {
    renderer: PetInteraction,
    tracks: BTreeMap<String, Vec<MotionPoint>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bubu: Option<BTreeMap<String, Vec<MotionPoint>>>,
    #[serde(rename = "loop", skip_serializing_if = "Option::is_none")]
    repeat: Option<MotionLoop>,
}

impl ActionMotion {
    fn valid(&self, duration: u32) -> bool {
        fn tracks_valid(tracks: &BTreeMap<String, Vec<MotionPoint>>, limit: u32) -> bool {
            (1..=64).contains(&tracks.len())
                && tracks.iter().all(|(name, points)| {
                    name.split('.').count() <= 2
                        && name.split('.').all(|part| {
                            (1..=40).contains(&part.len())
                                && part.as_bytes()[0].is_ascii_alphabetic()
                                && part.bytes().all(|byte| byte.is_ascii_alphanumeric())
                                && !matches!(part, "constructor" | "prototype")
                        })
                        && (1..=2048).contains(&points.len())
                        && points[0].0 == 0
                        && points.last().is_some_and(|point| point.0 <= limit)
                        && points.windows(2).all(|pair| pair[0].0 < pair[1].0)
                        && points.iter().all(|point| match &point.1 {
                            MotionValue::Number(value) => (-30_000.0..=30_000.0).contains(value),
                            MotionValue::Label(value) => {
                                !value.is_empty()
                                    && value.len() <= 32
                                    && value.bytes().all(|byte| byte.is_ascii_alphanumeric())
                            }
                            MotionValue::Toggle(_) | MotionValue::Absent(()) => true,
                        })
                })
        }
        let limit = if let Some(repeat) = &self.repeat {
            let Some(end) = repeat.start_ms.checked_add(repeat.duration_ms) else {
                return false;
            };
            if repeat.duration_ms < 16 || end > duration {
                return false;
            }
            end
        } else {
            duration
        };
        tracks_valid(&self.tracks, limit)
            && self.bubu.as_ref().is_none_or(|tracks| {
                tracks_valid(tracks, limit)
                    && tracks.keys().all(|key| self.tracks.contains_key(key))
            })
    }
}

fn values_in(values: impl IntoIterator<Item = Option<f64>>, min: f64, max: f64) -> bool {
    values
        .into_iter()
        .flatten()
        .all(|value| (min..=max).contains(&value))
}

fn valid_vector_path(path: &str) -> bool {
    const COMMANDS: &str = "MmZzLlHhVvCcSsQqTtAa";
    (1..=1024).contains(&path.len())
        && path.trim_start().starts_with(['M', 'm'])
        && path.bytes().all(|byte| {
            byte.is_ascii_digit()
                || byte.is_ascii_whitespace()
                || COMMANDS.as_bytes().contains(&byte)
                || b",.+-".contains(&byte)
        })
        && path
            .split(|c: char| c.is_ascii_whitespace() || COMMANDS.contains(c) || ",+-".contains(c))
            .filter(|part| !part.is_empty())
            .all(|part| part.parse::<f64>().is_ok_and(|value| value <= 2048.0))
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActionOverlay {
    from_ms: u32,
    until_ms: u32,
    #[serde(default)]
    x: i16,
    #[serde(default)]
    y: i16,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<PngImage>,
}

impl ActionOverlay {
    fn valid(&self, duration: u32, root: &Path) -> bool {
        self.from_ms < self.until_ms
            && self.until_ms <= duration
            && (-96..=96).contains(&self.x)
            && (-96..=96).contains(&self.y)
            && match (&self.text, &self.image) {
                (Some(text), None) => valid_action_label(text),
                (None, Some(image)) => image.load(root).is_some(),
                _ => false,
            }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ActionDefinition {
    id: String,
    pub(crate) label: String,
    pub(crate) category: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) animation: Option<PetInteraction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    motion: Option<ActionMotion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    characters: Option<Vec<Character>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    idle_weight: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    order: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    keyframes: Option<Vec<ActionKeyframe>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tracks: Option<BTreeMap<String, Vec<ActionTrackPoint>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    overlay: Option<ActionOverlay>,
    #[serde(skip_serializing_if = "Option::is_none")]
    facing: Option<ActionFacing>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shapes: Option<BTreeMap<String, Vec<ActionVectorPath>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    layers: Option<Vec<ActionLayer>>,
}

impl ActionDefinition {
    pub(crate) fn supports(&self, character: Character) -> bool {
        let supported = match self
            .motion
            .as_ref()
            .map(|motion| &motion.renderer)
            .or(self.animation.as_ref())
        {
            Some(PetInteraction::Makeup) => character == Character::一二,
            Some(PetInteraction::NosePick) => character == Character::布布,
            _ => true,
        };
        supported
            && self
                .characters
                .as_ref()
                .is_none_or(|characters| characters.contains(&character))
    }

    fn valid_layers(&self, duration: u32) -> bool {
        let (Some(shapes), Some(layers)) = (&self.shapes, &self.layers) else {
            return self.shapes.is_none() && self.layers.is_none();
        };
        let color = |value: &str| {
            value.strip_prefix('#').is_some_and(|digits| {
                matches!(digits.len(), 3 | 6 | 8)
                    && digits.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        };
        (1..=16).contains(&shapes.len())
            && (1..=24).contains(&layers.len())
            && shapes.iter().all(|(id, paths)| {
                valid_action_id(id)
                    && (1..=8).contains(&paths.len())
                    && paths.iter().all(|path| {
                        valid_vector_path(&path.d)
                            && path.clip.as_deref().is_none_or(valid_vector_path)
                            && (path.fill.is_some() || path.stroke.is_some())
                            && path
                                .fill
                                .as_deref()
                                .is_none_or(|fill| fill == "character-fur" || color(fill))
                            && path.stroke.as_deref().is_none_or(color)
                            && values_in([path.stroke_width], 0.1, 16.0)
                    })
            })
            && layers.iter().all(|layer| {
                let frames = &layer.keyframes;
                shapes.contains_key(&layer.shape)
                    && (2..=64).contains(&frames.len())
                    && frames
                        .windows(2)
                        .all(|frames| frames[0].at_ms < frames[1].at_ms)
                    && frames.last().is_some_and(|frame| frame.at_ms <= duration)
                    && frames.iter().all(|frame| {
                        values_in([frame.x, frame.y], -800.0, 800.0)
                            && values_in([frame.rotation], -360.0, 360.0)
                            && values_in([frame.scale_x, frame.scale_y], 0.05, 4.0)
                            && values_in([frame.opacity], 0.0, 1.0)
                    })
            })
    }

    fn valid_playback(&self, schema: u32, root: &Path) -> bool {
        if schema == 1 {
            return self.animation.is_some()
                && self.duration_ms.is_none()
                && self.keyframes.is_none()
                && self.tracks.is_none()
                && self.motion.is_none()
                && self.order.is_none()
                && self.overlay.is_none()
                && self.idle_weight.is_none()
                && self.status_text.is_none()
                && self.exit_ms.is_none()
                && self.facing.is_none()
                && self.shapes.is_none()
                && self.layers.is_none();
        }
        let Some(duration) = self
            .duration_ms
            .filter(|duration| (100..=30_000).contains(duration))
        else {
            return false;
        };
        if !self.valid_layers(duration)
            || self
                .overlay
                .as_ref()
                .is_some_and(|overlay| !overlay.valid(duration, root))
            || self.idle_weight.is_some_and(|weight| weight > 10)
            || self
                .status_text
                .as_ref()
                .is_some_and(|text| !valid_action_label(text))
        {
            return false;
        }
        if let Some(motion) = &self.motion {
            return self.animation.is_none()
                && self.keyframes.is_none()
                && self.tracks.is_none()
                && self.exit_ms.is_none()
                && motion.valid(duration);
        }
        if let Some(tracks) = &self.tracks {
            // 新版轨道与旧版整帧互斥，避免同一动作有两个姿势来源。
            return self.animation.is_none()
                && self.keyframes.is_none()
                && self.exit_ms.is_some_and(|ms| (80..=1_000).contains(&ms))
                && valid_action_tracks(tracks, duration);
        }
        match (&self.animation, &self.keyframes) {
            (Some(_), None) => self.exit_ms.is_none(),
            (None, Some(frames)) => {
                let mut previous = None;
                // 时间线必须覆盖整段动作，且只使用有限的角色局部坐标。
                self.exit_ms.is_some_and(|ms| (80..=1_000).contains(&ms))
                    && (2..=64).contains(&frames.len())
                    && frames.first().and_then(|frame| frame.at_ms) == Some(0)
                    && frames.last().and_then(|frame| frame.at_ms) == Some(duration)
                    && frames.iter().all(|frame| {
                        let Some(at) = frame.at_ms else {
                            return false;
                        };
                        let ordered = previous.is_none_or(|last| at > last);
                        previous = Some(at);
                        ordered
                            && values_in([frame.left_paw_x, frame.right_paw_x], 0.0, 600.0)
                            && values_in([frame.left_paw_y, frame.right_paw_y], 0.0, 500.0)
                            && values_in(
                                [
                                    frame.left_paw_reach,
                                    frame.right_paw_reach,
                                    frame.eye_open,
                                    frame.eyes_opacity,
                                    frame.mouth_opacity,
                                    frame.head_opacity,
                                    frame.body_opacity,
                                ],
                                0.0,
                                1.0,
                            )
                            && [frame.head_x, frame.head_y, frame.body_x, frame.body_y]
                                .into_iter()
                                .all(|value| (-24.0..=24.0).contains(&value))
                            && [frame.head_rotation, frame.body_rotation]
                                .into_iter()
                                .all(|value| (-30.0..=30.0).contains(&value))
                    })
            }
            _ => false,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActionPack {
    schema_version: u32,
    groups: Vec<ActionGroup>,
    #[serde(default)]
    items: Vec<ActionDefinition>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstalledAction {
    pub(crate) plugin_id: String,
    pub(crate) command_id: String,
    pub(crate) group_label: String,
    #[serde(flatten)]
    pub(crate) definition: ActionDefinition,
}

fn valid_action_id(id: &str) -> bool {
    (1..=48).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn valid_action_label(label: &str) -> bool {
    (1..=32).contains(&label.trim().chars().count()) && !label.chars().any(char::is_control)
}

fn read_actions(root: &Path, manifest: &Manifest) -> Option<ActionPack> {
    let file = relative_file(root, Path::new(manifest.actions()?))?;
    let bytes = read_small(&file).ok()?;
    if bytes.len() > 64 * 1024 {
        return None;
    }
    let mut pack: ActionPack = serde_json::from_slice(&bytes).ok()?;
    if pack.schema_version == 2 {
        if !pack.items.is_empty() {
            return None;
        }
        // 逐文件发现动作，限定在动作清单同级的 actions 目录内。
        let dir = Path::new(manifest.actions()?).parent()?.join("actions");
        let path = root.join(&dir);
        if !fs::symlink_metadata(&path).ok()?.is_dir() {
            return None;
        }
        for entry in fs::read_dir(path).ok()? {
            let entry = entry.ok()?;
            if entry.path().extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }
            if pack.items.len() >= 32 {
                return None;
            }
            let bytes = read_small(&relative_file(root, &dir.join(entry.file_name()))?).ok()?;
            if bytes.len() > 64 * 1024 {
                return None;
            }
            let item: ActionDefinition = serde_json::from_slice(&bytes).ok()?;
            if entry.path().file_stem()?.to_str()? != item.id {
                return None;
            }
            pack.items.push(item);
        }
        // 文件系统的遍历顺序不稳定，确保菜单顺序可重复。
        pack.items.sort_by(|a, b| {
            a.order
                .unwrap_or(u16::MAX)
                .cmp(&b.order.unwrap_or(u16::MAX))
                .then_with(|| a.id.cmp(&b.id))
        });
    }
    let mut groups = std::collections::BTreeSet::new();
    let mut seen = std::collections::BTreeSet::new();
    let valid = matches!(pack.schema_version, 1 | 2)
        && (1..=8).contains(&pack.groups.len())
        && pack.groups.iter().all(|group| {
            valid_action_id(&group.id)
                && valid_action_label(&group.label)
                && groups.insert(&group.id)
        })
        && (1..=32).contains(&pack.items.len())
        && pack.items.iter().all(|item| {
            valid_action_id(&item.id)
                && seen.insert(&item.id)
                && valid_action_label(&item.label)
                && groups.contains(&item.category)
                && item.valid_playback(pack.schema_version, root)
                && item.characters.as_ref().is_none_or(|roles| {
                    !roles.is_empty()
                        && roles.len() <= 2
                        && (roles.len() == 1 || roles[0] != roles[1])
                        && roles.iter().all(|role| item.supports(*role))
                })
        });
    valid.then_some(pack)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CharacterDefinition {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    name: String,
    #[serde(deserialize_with = "deserialize_renderer")]
    renderer: Character,
    appearance: Option<CharacterAppearance>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CharacterPalette {
    fur: String,
    blush: String,
}

// 八段三次贝塞尔曲线沿用 Canvas 模板的脸颊和下巴分段。
type HeadOutline = (
    [f64; 2],
    [f64; 6],
    [f64; 6],
    [f64; 6],
    [f64; 6],
    [f64; 6],
    [f64; 6],
    [f64; 6],
    [f64; 6],
);

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CharacterAppearance {
    palette: CharacterPalette,
    side_head: HeadOutline,
    front_head: HeadOutline,
}

impl CharacterAppearance {
    fn valid(&self) -> bool {
        fn color(value: &str) -> bool {
            value
                .as_bytes()
                .split_first()
                .is_some_and(|(&prefix, digits)| {
                    prefix == b'#' && digits.len() == 6 && digits.iter().all(u8::is_ascii_hexdigit)
                })
        }
        fn outline(path: &HeadOutline) -> bool {
            let (start, a, b, c, d, e, f, g, last) = path;
            // 坐标属于角色画布，首尾闭合以保证描边和命中区域使用同一个轮廓。
            start == &last[4..]
                && [start.as_slice(), a, b, c, d, e, f, g, last]
                    .into_iter()
                    .flatten()
                    .all(|value| (0.0..=240.0).contains(value))
        }
        color(&self.palette.fur)
            && color(&self.palette.blush)
            && outline(&self.side_head)
            && outline(&self.front_head)
    }
}

fn deserialize_renderer<'de, D: serde::Deserializer<'de>>(
    decoder: D,
) -> Result<Character, D::Error> {
    #[derive(Deserialize)]
    #[serde(rename_all = "lowercase")]
    enum Renderer {
        Yier,
        Bubu,
    }
    Ok(match Renderer::deserialize(decoder)? {
        Renderer::Yier => Character::一二,
        Renderer::Bubu => Character::布布,
    })
}

#[derive(Clone, Serialize)]
pub(crate) struct CharacterProfile {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) renderer: Character,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) appearance: Option<CharacterAppearance>,
}

fn read_character(contents: &[u8], id: &str) -> Option<CharacterProfile> {
    if contents.len() > 64 * 1024 {
        return None;
    }
    let def: CharacterDefinition = serde_json::from_slice(contents).ok()?;
    let supported = match (&def.appearance, def.schema_version) {
        (None, 1) => true,
        (Some(appearance), 2) => appearance.valid(),
        _ => false,
    };
    if !supported || !(1..=32).contains(&def.name.trim().chars().count()) {
        return None;
    }
    // 内置角色 ID 与模板固定对应，旧配对的角色标识才不会被替换。
    if id != builtin_character_id(def.renderer) {
        return None;
    }
    Some(CharacterProfile {
        id: id.into(),
        name: def.name.trim().to_owned(),
        renderer: def.renderer,
        appearance: def.appearance,
    })
}

pub(crate) fn builtin_character_profiles() -> Vec<CharacterProfile> {
    // 从应用内置资产加载，两只角色不依赖用户的插件目录或旧版启停记录。
    [
        (
            YIER,
            include_bytes!("../../plugins/builtin/character-yier/character.json").as_slice(),
        ),
        (
            BUBU,
            include_bytes!("../../plugins/builtin/character-bubu/character.json").as_slice(),
        ),
    ]
    .into_iter()
    .map(|(id, bytes)| read_character(bytes, id).expect("内置角色配置有效"))
    .collect()
}

impl Manifest {
    fn sleep_props(&self) -> Option<&str> {
        self.contributes
            .as_ref()
            .and_then(|entry| entry.sleep_props.as_deref())
            .or(self.sleep_props.as_deref())
    }

    fn character(&self) -> Option<&str> {
        self.contributes
            .as_ref()
            .and_then(|entry| entry.character.as_deref())
    }

    fn is_role(&self) -> bool {
        matches!(self.id.as_str(), YIER | BUBU) || self.character().is_some()
    }

    fn configuration(&self) -> Option<&str> {
        let contribution = self.contributes.as_ref()?;
        contribution
            .configuration
            .as_deref()
            .or(contribution.remote_companion.as_deref())
    }

    fn actions(&self) -> Option<&str> {
        self.contributes.as_ref()?.actions.as_deref()
    }

    fn contribution_file(&self) -> Option<&str> {
        self.sleep_props()
            .or(self.character())
            .or(self.configuration())
            .or(self.actions())
    }

    fn version_parts(&self) -> Option<[u32; 3]> {
        let mut parts = self.version.split('.');
        let [a, b, c] = [parts.next()?, parts.next()?, parts.next()?];
        if parts.next().is_some() {
            return None;
        }
        let parse = |part: &str| part.parse::<u32>().ok().filter(|n| n.to_string() == part);
        Some([parse(a)?, parse(b)?, parse(c)?])
    }

    fn valid(&self) -> bool {
        let contract = match self.schema_version {
            // 旧安装记录和已有安装包保持原格式，显式贡献点只用于新版清单。
            1 => {
                !matches!(self.id.as_str(), REMOTE | ACTIONS)
                    && self.sleep_props.is_some()
                    && self.contributes.is_none()
                    && self.author.is_none()
                    && self.kind.is_none()
                    && self.activation_events.is_none()
                    && self.permissions.is_none()
            }
            2 => {
                self.sleep_props.is_none()
                    && self.contributes.is_some()
                    && self
                        .author
                        .as_ref()
                        .is_some_and(|author| (1..=64).contains(&author.trim().chars().count()))
                    && self.kind.is_some()
                    && BUILTIN_IDS.contains(&self.id.as_str())
                        == (self.kind == Some(PluginKind::Builtin))
                    && [self.sleep_props(), self.character(), self.configuration(), self.actions()]
                        .into_iter().flatten().count() == 1
                    && self.contributes.as_ref().is_some_and(|contribution| {
                        contribution.remote_companion.is_none()
                            || (self.id == REMOTE && contribution.configuration.is_none())
                    })
                    && (self.id != REMOTE || self.configuration().is_some())
                    && (self.id != ACTIONS || self.actions().is_some())
                    && self.activation_events.as_deref().is_some_and(|events| {
                        let expected = if self.id == REMOTE {
                            "onRemoteEnabled"
                        } else if self.sleep_props().is_none() {
                            "onStartup"
                        } else {
                            "onState:sleeping"
                        };
                        events == [expected]
                    })
                    // 只有绑定宿主网络实现的官方陪伴包可以声明联机权限。
                    && self.permissions.as_deref().is_some_and(|permissions| {
                        if self.id == REMOTE { permissions == ["network:companion"] }
                        else { permissions.is_empty() }
                    })
            }
            _ => false,
        };
        contract
            && self.api_version == 1
            && self.id.len() <= 72
            && self.id.contains('.')
            && self.id.split('.').all(|part| {
                !part.is_empty()
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            })
            && self.version_parts().is_some()
            && (1..=64).contains(&self.name.chars().count())
            && self.description.chars().count() <= 240
            && self
                .contribution_file()
                .is_some_and(|file| file.ends_with(".json") && relative(Path::new(file)))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Package {
    manifest: Manifest,
    files: BTreeMap<String, Vec<u8>>,
}

impl Package {
    fn builtin(id: &str) -> Option<Self> {
        let (manifest, files): (&[u8], Vec<(&str, &[u8])>) = match id {
            BUILTIN => (
                BUILTIN_MANIFEST,
                vec![
                    ("sleep-props.json", BUILTIN_PROPS),
                    ("assets/sleep-pillow.png", BUILTIN_IMAGE),
                ],
            ),
            ACTIONS => {
                let mut files = vec![(
                    "actions.json",
                    include_bytes!("../../plugins/builtin/interactions/actions.json").as_slice(),
                )];
                const ACTION_FILES: &[(&str, &[u8])] =
                    include!(concat!(env!("OUT_DIR"), "/interaction_files.rs"));
                files.extend_from_slice(ACTION_FILES);
                (ACTIONS_MANIFEST, files)
            }
            REMOTE => (
                include_bytes!("../../plugins/builtin/remote-companion/plugin.json"),
                vec![(
                    "companion.json",
                    include_bytes!("../../plugins/builtin/remote-companion/companion.json"),
                )],
            ),
            _ => return None,
        };
        Some(Self {
            manifest: serde_json::from_slice(manifest).expect("内置插件清单有效"),
            files: files
                .into_iter()
                .map(|(name, bytes)| (name.into(), bytes.to_vec()))
                .collect(),
        })
    }

    fn trusted_builtin(&self) -> bool {
        let Some(current) = Self::builtin(&self.manifest.id) else {
            return false;
        };
        if self.manifest == current.manifest {
            return self.files == current.files;
        }
        if self.manifest.id != BUILTIN {
            return false;
        }
        let mut legacy = current.manifest;
        legacy.version = "1.0.0".into();
        // 官方 1.0.0 枕头包使用同一素材，仍可通过本地导入恢复。
        legacy.sleep_props = legacy.sleep_props().map(str::to_owned);
        legacy.schema_version = 1;
        legacy.author = None;
        legacy.kind = None;
        legacy.activation_events = None;
        legacy.contributes = None;
        legacy.permissions = None;
        self.manifest == legacy && self.files == current.files
    }

    fn valid(&self) -> bool {
        self.manifest.valid()
            && self.files.len() <= 24
            && self
                .manifest
                .contribution_file()
                .is_some_and(|file| self.files.contains_key(file))
            && self.files.iter().all(|(name, bytes)| {
                let path = Path::new(name);
                name.len() <= 160
                    && name != "plugin.json"
                    && relative(path)
                    && matches!(
                        path.extension().and_then(|ext| ext.to_str()),
                        Some("json" | "png")
                    )
                    && bytes.len() <= 1024 * 1024
            })
            && self.files.values().map(Vec::len).sum::<usize>() <= MAX_PACKAGE
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Installation {
    manifest: Manifest,
    enabled: bool,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Registry {
    #[serde(default = "registry_schema")]
    schema_version: u32,
    entries: BTreeMap<String, Installation>,
}

fn registry_schema() -> u32 {
    1
}

#[derive(Serialize)]
pub(crate) struct PluginEntry {
    id: String,
    name: String,
    description: String,
    version: String,
    #[serde(rename = "availableVersion")]
    available_version: Option<String>,
    author: Option<String>,
    builtin: bool,
    installed: bool,
    enabled: bool,
}

pub(crate) struct PluginStore(Mutex<Store>);

struct Store {
    root: Option<PathBuf>,
    registry: Registry,
    writable: bool,
    props: SleepProps,
    actions: Vec<InstalledAction>,
}

impl PluginStore {
    pub(crate) fn load(home: Option<PathBuf>) -> Self {
        let home = home.map(|path| path.join(".yierbubu-pets"));
        let root = home.as_ref().map(|path| path.join("plugins"));
        let mut store = Store {
            root,
            registry: Registry {
                schema_version: 1,
                ..Registry::default()
            },
            writable: true,
            props: SleepProps::default(),
            actions: Vec::new(),
        };

        if let Some(root) = &store.root {
            let path = root.join("installed.json");
            let result = if fs::symlink_metadata(root).is_ok_and(|meta| !meta.is_dir()) {
                Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "插件根目录不可读",
                ))
            } else {
                read_small(&path)
            };
            match result {
                Ok(bytes) => match serde_json::from_slice::<Registry>(&bytes) {
                    Ok(registry)
                        if matches!(registry.schema_version, 1..=REGISTRY_SCHEMA)
                            && registry.entries.len() <= MAX_INSTALLATIONS + 4
                            && registry.entries.iter().all(|(id, entry)| {
                                id == &entry.manifest.id && entry.manifest.valid()
                            }) =>
                    {
                        store.registry = registry;
                    }
                    _ => store.writable = false,
                },
                // 只在首次创建注册表时预装。用户卸载后保留空注册表，重启不会再次装回。
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    if let Err(error) = store.install(Package::builtin(BUILTIN).unwrap()) {
                        eprintln!("初始化内置插件失败：{error}");
                    }
                }
                Err(_) => store.writable = false,
            }
        }
        // 一次性补装新内置插件，完成迁移后尊重用户禁用或卸载的选择。
        if store.root.is_some() && store.writable && store.registry.schema_version < REGISTRY_SCHEMA
        {
            if let Err(error) = store.migrate_registry() {
                eprintln!("初始化内置插件失败：{error}");
            }
        }
        store.reload();
        Self(Mutex::new(store))
    }
}

fn read_small(path: &Path) -> io::Result<Vec<u8>> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() > 128 * 1024 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "插件注册表不可读",
        ));
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(128 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 128 * 1024 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "插件注册表过大"));
    }
    Ok(bytes)
}

fn ensure_directory(path: &Path) -> io::Result<()> {
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(error)
            if error.kind() == io::ErrorKind::AlreadyExists
                && fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir()) =>
        {
            Ok(())
        }
        Err(error) => Err(error),
    }
}

impl Store {
    fn migrate_registry(&mut self) -> Result<(), String> {
        if self.registry.schema_version < 3 && !self.registry.entries.contains_key(REMOTE) {
            self.install(Package::builtin(REMOTE).unwrap())?;
        }
        let actions = Package::builtin(ACTIONS).unwrap();
        let previous = self.registry.entries.get(ACTIONS);
        let activate = previous.map_or(self.registry.schema_version < 4, |entry| {
            entry.manifest.version != actions.manifest.version
        });
        if activate {
            // 只激活随应用发布的这一版。旧目录可能有用户改过的动作，保留其文件和启用状态。
            if self
                .installed_path(&actions.manifest)
                .is_some_and(|path| read_actions(&path, &actions.manifest).is_some())
            {
                let enabled = previous.is_none_or(|entry| entry.enabled);
                let mut next = self.registry.clone();
                next.entries.insert(
                    ACTIONS.into(),
                    Installation {
                        manifest: actions.manifest,
                        enabled,
                    },
                );
                self.save(next)?;
            } else {
                self.install(actions)?;
            }
        }
        let mut registry = self.registry.clone();
        registry.schema_version = REGISTRY_SCHEMA;
        self.save(registry)
    }

    fn installed_path(&self, manifest: &Manifest) -> Option<PathBuf> {
        let root = self.root.as_ref()?.canonicalize().ok()?;
        let dir = root
            .join(&manifest.id)
            .join(&manifest.version)
            .canonicalize()
            .ok()?;
        dir.starts_with(&root).then_some(dir)
    }

    fn writable_root(&self) -> Result<&Path, String> {
        if !self.writable {
            return Err("插件注册表无法读取，原文件已保留。".into());
        }
        let root = self.root.as_deref().ok_or("无法定位插件目录。")?;
        if let Some(parent) = root.parent() {
            fs::create_dir_all(parent).map_err(io_error)?;
        }
        ensure_directory(root).map_err(io_error)?;
        Ok(root)
    }

    fn save(&mut self, next: Registry) -> Result<(), String> {
        let root = self.writable_root()?;
        let temp = root.join(format!(".installed-{}.tmp", std::process::id()));
        let bytes = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(io_error)?;
        let result = file.write_all(&bytes).and_then(|_| file.sync_all());
        drop(file);
        if let Err(error) = result.and_then(|_| fs::rename(&temp, root.join("installed.json"))) {
            let _ = fs::remove_file(&temp);
            return Err(io_error(error));
        }
        self.registry = next;
        self.reload();
        Ok(())
    }

    fn reload(&mut self) {
        self.props = self.collect_props(None).unwrap_or_default();
        self.actions = self.collect_actions();
    }

    fn collect_actions(&self) -> Vec<InstalledAction> {
        let mut actions = Vec::new();
        let builtin: Manifest = serde_json::from_slice(ACTIONS_MANIFEST).expect("内置插件清单有效");
        for (id, entry) in &self.registry.entries {
            if !entry.enabled || entry.manifest.actions().is_none() {
                continue;
            }
            // 迁移失败时也不播放旧版内置动作，避免双端协同使用不同定义。
            if id == ACTIONS && entry.manifest.version != builtin.version {
                continue;
            }
            if let Some(mut pack) = self
                .installed_path(&entry.manifest)
                .and_then(|path| read_actions(&path, &entry.manifest))
            {
                pack.items.sort_by_key(|definition| {
                    pack.groups
                        .iter()
                        .position(|group| group.id == definition.category)
                });
                actions.extend(pack.items.into_iter().map(|definition| {
                    let group = pack
                        .groups
                        .iter()
                        .find(|group| group.id == definition.category)
                        .expect("动作分组已校验");
                    InstalledAction {
                        plugin_id: id.clone(),
                        command_id: format!("{id}/{}", definition.id),
                        group_label: group.label.clone(),
                        definition,
                    }
                }));
            }
        }
        actions
    }

    fn collect_props(&self, required: Option<&str>) -> Option<SleepProps> {
        let root = self.root.as_ref()?;
        let home = root.parent()?;
        let mut props = SleepProps::load_from(home, Path::new("sleep-props.json"));
        let mut builtin_contributes = false;
        let mut required_available = required.is_none();
        for (id, entry) in &self.registry.entries {
            if !entry.enabled || entry.manifest.is_role() {
                continue;
            }
            let Some(file) = entry.manifest.sleep_props() else {
                continue;
            };
            let Some(dir) = self.installed_path(&entry.manifest) else {
                continue;
            };
            let contribution = SleepProps::load_from(&dir, Path::new(file));
            let available = contribution.has_items();
            if id == BUILTIN {
                builtin_contributes = available;
            }
            if required == Some(id.as_str()) {
                required_available = available;
            }
            props.extend(contribution, (id != BUILTIN).then_some(id.as_str()));
        }
        // 禁用或卸载时，旧文件不能绕过插件开关。启用时仍保留已有外观定制。
        if !builtin_contributes {
            props.remove("sleep-pillow");
        }
        required_available.then_some(props)
    }

    fn entries(&self) -> Vec<PluginEntry> {
        let entry = |manifest: &Manifest,
                     installed: Option<&Installation>,
                     builtin: Option<&Manifest>| PluginEntry {
            id: manifest.id.clone(),
            name: manifest.name.clone(),
            description: manifest.description.clone(),
            version: manifest.version.clone(),
            available_version: builtin
                .filter(|built| {
                    installed.is_some() && manifest.version_parts() < built.version_parts()
                })
                .map(|built| built.version.clone()),
            author: manifest.author.clone(),
            builtin: builtin.is_some(),
            installed: installed.is_some(),
            enabled: installed.is_some_and(|installation| installation.enabled),
        };
        let mut entries: Vec<_> = [BUILTIN, REMOTE, ACTIONS]
            .iter()
            .filter_map(|id| {
                let builtin = Package::builtin(id)?.manifest;
                let installed = self.registry.entries.get(*id);
                Some(entry(
                    installed.map_or(&builtin, |item| &item.manifest),
                    installed,
                    Some(&builtin),
                ))
            })
            .collect();
        entries.extend(
            self.registry
                .entries
                .values()
                .filter(|item| {
                    !item.manifest.is_role() && !BUILTIN_IDS.contains(&item.manifest.id.as_str())
                })
                .map(|item| entry(&item.manifest, Some(item), None)),
        );
        entries
    }

    fn install(&mut self, package: Package) -> Result<(), String> {
        // 旧版文件和注册记录留在磁盘，当前版本只允许应用随附的两只角色。
        if package.manifest.is_role() {
            return Err("此安装包与当前版本不兼容。".into());
        }
        if !package.valid() {
            return Err("插件清单或素材无效，或与当前客户端不兼容。".into());
        }
        let previous = self.registry.entries.get(&package.manifest.id).cloned();
        if previous.is_none()
            && !matches!(package.manifest.id.as_str(), REMOTE | ACTIONS)
            && self
                .registry
                .entries
                .values()
                .filter(|entry| {
                    !matches!(entry.manifest.id.as_str(), REMOTE | ACTIONS)
                        && !entry.manifest.is_role()
                })
                .count()
                >= MAX_INSTALLATIONS
        {
            return Err("已达到本机安装上限。".into());
        }
        let id_dir = self.writable_root()?.join(&package.manifest.id);
        ensure_directory(&id_dir).map_err(io_error)?;
        let target = id_dir.join(&package.manifest.version);
        let staging = id_dir.join(format!(".install-{}", std::process::id()));
        if target.symlink_metadata().is_ok() {
            return Err("此版本的插件文件已存在。".into());
        }

        fs::create_dir(&staging).map_err(io_error)?;
        let stage = (|| {
            for (name, bytes) in package.files {
                let path = staging.join(name);
                if let Some(parent) = path.parent() {
                    fs::create_dir_all(parent).map_err(io_error)?;
                }
                OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(path)
                    .and_then(|mut file| file.write_all(&bytes))
                    .map_err(io_error)?;
            }
            fs::write(
                staging.join("plugin.json"),
                serde_json::to_vec(&package.manifest).map_err(|error| error.to_string())?,
            )
            .map_err(io_error)?;
            let available = match package.manifest.sleep_props() {
                Some(file) => SleepProps::load_from(&staging, Path::new(file)).has_items(),
                None if package.manifest.actions().is_some() => {
                    read_actions(&staging, &package.manifest).is_some()
                }
                None => read_config(&staging, &package.manifest).is_some(),
            };
            if !available {
                return Err("插件没有可用的贡献配置。".into());
            }
            fs::rename(&staging, &target).map_err(io_error)
        })();
        if let Err(error) = stage {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
        // 先完成素材安装，再提交版本选择。失败时仍使用原插件版本。
        let mut next = self.registry.clone();
        next.entries.insert(
            package.manifest.id.clone(),
            Installation {
                manifest: package.manifest,
                enabled: previous.as_ref().is_none_or(|entry| entry.enabled),
            },
        );
        if let Err(error) = self.save(next) {
            let _ = fs::remove_dir_all(&target);
            return Err(error);
        }
        // 内置动作旧目录可能有用户编辑，注册表切换版本后仍保留目录以便找回。
        if let Some(previous) = previous.filter(|entry| entry.manifest.id != ACTIONS) {
            let _ = fs::remove_dir_all(id_dir.join(previous.manifest.version));
        }
        Ok(())
    }

    fn uninstall(&mut self, id: &str) -> Result<(), String> {
        let mut next = self.registry.clone();
        let entry = next.entries.remove(id).ok_or("插件未安装。")?;
        let id_dir = self.writable_root()?.join(id);
        if let Ok(meta) = fs::symlink_metadata(&id_dir) {
            if !meta.is_dir() {
                return Err("插件目录不可操作。".into());
            }
        }
        let target = id_dir.join(entry.manifest.version);
        let trash = id_dir.join(format!(".remove-{}", std::process::id()));
        let moved = match fs::symlink_metadata(&target) {
            Ok(meta) if meta.is_dir() && trash.symlink_metadata().is_err() => {
                fs::rename(&target, &trash).map_err(io_error)?;
                true
            }
            Ok(_) => return Err("插件文件不可操作。".into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => false,
            Err(error) => return Err(io_error(error)),
        };
        if let Err(error) = self.save(next) {
            if moved {
                let _ = fs::rename(&trash, &target);
            }
            return Err(error);
        }
        if moved {
            let _ = fs::remove_dir_all(&trash);
        }
        Ok(())
    }
}

fn io_error(error: io::Error) -> String {
    format!("插件文件操作失败：{error}")
}

impl PluginStore {
    pub(crate) fn actions(&self) -> Vec<InstalledAction> {
        self.0.lock().unwrap().actions.clone()
    }

    fn action_image(&self, id: &str) -> Option<Vec<u8>> {
        let store = self.0.lock().unwrap();
        // IPC 只接受已启用动作的命令 ID，素材路径由注册表提供。
        let action = store
            .actions
            .iter()
            .find(|action| action.command_id == id)?;
        let entry = store.registry.entries.get(&action.plugin_id)?;
        let image = action.definition.overlay.as_ref()?.image.as_ref()?;
        image.load(&store.installed_path(&entry.manifest)?)
    }

    pub(crate) fn config(&self, id: &str) -> Option<serde_json::Value> {
        let store = self.0.lock().unwrap();
        let entry = store
            .registry
            .entries
            .get(id)
            .filter(|entry| entry.enabled)?;
        read_config(&store.installed_path(&entry.manifest)?, &entry.manifest)
    }
}

#[tauri::command]
pub(crate) fn get_plugin_config(
    plugins: State<'_, PluginStore>,
    id: String,
) -> Result<serde_json::Value, String> {
    plugins
        .config(&id)
        .ok_or_else(|| "插件未启用或配置不可用。".into())
}

#[tauri::command]
pub(crate) fn get_action_image(
    plugins: State<'_, PluginStore>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    plugins
        .action_image(&id)
        .map(tauri::ipc::Response::new)
        .ok_or_else(|| "动作素材不可用。".into())
}

#[tauri::command]
pub(crate) fn list_plugin_actions(plugins: State<'_, PluginStore>) -> Vec<InstalledAction> {
    plugins.actions()
}

#[tauri::command]
pub(crate) fn list_plugins(plugins: State<'_, PluginStore>) -> Vec<PluginEntry> {
    plugins.0.lock().unwrap().entries()
}

#[tauri::command]
pub(crate) fn change_plugin(
    app: AppHandle,
    plugins: State<'_, PluginStore>,
    id: String,
    action: String,
) -> Result<Vec<PluginEntry>, String> {
    let mut store = plugins.0.lock().unwrap();
    if matches!(id.as_str(), YIER | BUBU)
        || store
            .registry
            .entries
            .get(&id)
            .is_some_and(|entry| entry.manifest.is_role())
    {
        return Err("未找到可管理的插件。".into());
    }
    match action.as_str() {
        "install" | "update" => {
            store.install(Package::builtin(&id).ok_or("该插件不在内置目录中。")?)?
        }
        "reload" => {
            let entry = store
                .registry
                .entries
                .get(&id)
                .filter(|entry| entry.enabled)
                .ok_or("插件未启用。")?;
            if entry.manifest.actions().is_some() {
                store
                    .installed_path(&entry.manifest)
                    .and_then(|path| read_actions(&path, &entry.manifest))
                    .ok_or("动作配置不可用。")?;
                store.actions = store.collect_actions();
            } else if entry.manifest.configuration().is_some() {
                store
                    .installed_path(&entry.manifest)
                    .and_then(|path| read_config(&path, &entry.manifest))
                    .ok_or("插件配置不可用。")?;
            } else {
                // 手动重载失败时保留正在使用的贡献，避免编辑到一半就丢失道具。
                store.props = store
                    .collect_props(Some(&id))
                    .ok_or("没有可重载的道具，请检查插件素材。")?;
            }
        }
        "enable" | "disable" => {
            let mut next = store.registry.clone();
            next.entries.get_mut(&id).ok_or("插件未安装。")?.enabled = action == "enable";
            store.save(next)?;
        }
        "uninstall" => store.uninstall(&id)?,
        _ => return Err("不支持此插件操作。".into()),
    }
    let entries = store.entries();
    drop(store);
    crate::desktop::sync_remote_plugin(&app);
    let _ = app.emit("pet-plugins", ());
    Ok(entries)
}

#[tauri::command]
pub(crate) fn install_plugin_file(
    app: AppHandle,
    plugins: State<'_, PluginStore>,
    contents: String,
) -> Result<Vec<PluginEntry>, String> {
    if contents.len() > 8 * 1024 * 1024 {
        return Err("插件安装包过大。".into());
    }
    let package: Package = serde_json::from_str(&contents).map_err(|_| "无法读取插件安装包。")?;
    if BUILTIN_IDS.contains(&package.manifest.id.as_str()) && !package.trusted_builtin() {
        return Err("安装包与应用支持的官方插件版本不一致。".into());
    }
    let mut store = plugins.0.lock().unwrap();
    store.install(package)?;
    let entries = store.entries();
    drop(store);
    crate::desktop::sync_remote_plugin(&app);
    let _ = app.emit("pet-plugins", ());
    Ok(entries)
}

#[tauri::command]
pub(crate) fn get_sleep_props(
    plugins: State<'_, PluginStore>,
) -> Result<serde_json::Value, String> {
    serde_json::to_value(plugins.0.lock().unwrap().props.items()).map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn get_sleep_prop_png(
    plugins: State<'_, PluginStore>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    plugins
        .0
        .lock()
        .unwrap()
        .props
        .png(&id)
        .cloned()
        .map(tauri::ipc::Response::new)
        .ok_or_else(|| "找不到道具图片。".into())
}
