use std::{
    collections::HashMap,
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::appearance::PillowPlacement;

const MAX_PNG_BYTES: u64 = 1024 * 1024;
const MAX_FILE_BYTES: u64 = 64 * 1024;
const MAX_PROPS: usize = 16;

#[derive(Deserialize, Serialize)]
enum Trigger {
    #[serde(rename = "sleeping")]
    Sleeping,
}

#[derive(Deserialize, Serialize)]
enum Anchor {
    #[serde(rename = "sleep_spot")]
    SleepSpot,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Layer {
    BehindWorkstation,
    OverWorkstation,
}

#[derive(Deserialize, Serialize)]
struct CharacterPresets {
    yier: Option<PillowPlacement>,
    bubu: Option<PillowPlacement>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VectorPath {
    d: String,
    fill: Option<String>,
    stroke: Option<String>,
    stroke_width: Option<u8>,
}

impl VectorPath {
    fn valid(&self) -> bool {
        let color_valid = |color: &str| {
            color.strip_prefix('#').is_some_and(|hex| {
                matches!(hex.len(), 3 | 6 | 8) && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        };
        !self.d.is_empty()
            && self.d.len() <= 4096
            && (self.fill.is_some() || self.stroke.is_some())
            && self.fill.as_deref().is_none_or(color_valid)
            && self.stroke.as_deref().is_none_or(color_valid)
            && self
                .stroke_width
                .is_none_or(|width| (1..=16).contains(&width))
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PngImage {
    src: String,
    width: u16,
    height: u16,
}

impl PngImage {
    pub(crate) fn load(&self, root: &Path) -> Option<Vec<u8>> {
        let relative = Path::new(&self.src);
        if relative.extension().and_then(|ext| ext.to_str()) != Some("png")
            || !(1..=600).contains(&self.width)
            || !(1..=500).contains(&self.height)
        {
            return None;
        }
        let image = relative_file(root, relative)?;
        // 解析符号链接后再检查根目录，素材只能从当前配置目录内读取。
        if !fs::metadata(&image).is_ok_and(|info| info.len() <= MAX_PNG_BYTES) {
            return None;
        }
        let mut bytes = Vec::new();
        File::open(image)
            .ok()?
            .take(MAX_PNG_BYTES + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        let header = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR";
        if bytes.len() > MAX_PNG_BYTES as usize || !bytes.starts_with(header) {
            return None;
        }
        let width = u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?);
        let height = u32::from_be_bytes(bytes.get(20..24)?.try_into().ok()?);
        // 先限制解码尺寸，再把 PNG 交给 WebView，保护画布与内存。
        ((1..=2048).contains(&width) && (1..=2048).contains(&height)).then_some(bytes)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SleepProp {
    id: String,
    when: Trigger,
    anchor: Anchor,
    layer: Layer,
    characters: CharacterPresets,
    #[serde(default)]
    paths: Vec<VectorPath>,
    image: Option<PngImage>,
}

impl SleepProp {
    fn valid(&self) -> bool {
        !self.id.is_empty()
            && self.id.len() <= 48
            && self
                .id
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
            && (self.characters.yier.is_some() || self.characters.bubu.is_some())
            && self.characters.yier.is_none_or(PillowPlacement::valid)
            && self.characters.bubu.is_none_or(PillowPlacement::valid)
            && match self.image {
                Some(_) => self.paths.is_empty(),
                None => {
                    (1..=8).contains(&self.paths.len()) && self.paths.iter().all(VectorPath::valid)
                }
            }
    }
}

#[derive(Default)]
pub(crate) struct SleepProps {
    items: Vec<SleepProp>,
    pngs: HashMap<String, Vec<u8>>,
}

impl SleepProps {
    pub(crate) fn load_from(root: &Path, entry: &Path) -> Self {
        let Some(file) = relative_file(root, entry) else {
            return Self::default();
        };
        // 只读普通、小尺寸的配置文件，避免异常文件阻塞本地启动。
        if !fs::metadata(&file).is_ok_and(|info| info.is_file() && info.len() <= MAX_FILE_BYTES) {
            return Self::default();
        }
        let mut data = Vec::new();
        if File::open(file)
            .and_then(|config| config.take(MAX_FILE_BYTES + 1).read_to_end(&mut data))
            .is_err()
            || data.len() as u64 > MAX_FILE_BYTES
        {
            return Self::default();
        }
        let Ok(config) = serde_json::from_slice::<serde_json::Value>(&data) else {
            return Self::default();
        };
        let Some(items) = config["items"]
            .as_array()
            .filter(|_| config["schemaVersion"].as_u64() == Some(1))
        else {
            return Self::default();
        };
        let Ok(root) = root.canonicalize() else {
            return Self::default();
        };
        let mut props = Self::default();
        // 单项配置出错时只跳过此道具，重复 ID 保留先成功加载的定义。
        for value in items.iter().take(MAX_PROPS) {
            let Ok(prop) = serde_json::from_value::<SleepProp>(value.clone()) else {
                continue;
            };
            if !prop.valid() || props.items.iter().any(|previous| previous.id == prop.id) {
                continue;
            }
            if let Some(image) = &prop.image {
                let Some(png) = image.load(&root) else {
                    continue;
                };
                props.pngs.insert(prop.id.clone(), png);
            }
            props.items.push(prop);
        }
        props
    }

    pub(crate) fn has_items(&self) -> bool {
        !self.items.is_empty()
    }

    pub(crate) fn remove(&mut self, id: &str) {
        self.items.retain(|item| item.id != id);
        self.pngs.remove(id);
    }

    pub(crate) fn extend(&mut self, other: Self, namespace: Option<&str>) {
        for mut item in other.items {
            let png = other.pngs.get(&item.id);
            if let Some(namespace) = namespace {
                item.id = format!("{namespace}/{}", item.id);
            }
            // 本机旧配置可以覆盖内置枕头的资源与预设。
            if !self.items.iter().any(|existing| existing.id == item.id) {
                if let Some(png) = png {
                    self.pngs.insert(item.id.clone(), png.clone());
                }
                self.items.push(item);
            }
        }
    }

    pub(crate) fn items(&self) -> &[SleepProp] {
        &self.items
    }

    pub(crate) fn png(&self, id: &str) -> Option<&Vec<u8>> {
        self.pngs.get(id)
    }
}

pub(crate) fn relative(path: &Path) -> bool {
    path.to_str()
        .is_some_and(|value| !value.is_empty() && !value.contains(['\\', ':']))
        && path
            .components()
            .all(|component| matches!(component, Component::Normal(_)))
}

pub(crate) fn relative_file(root: &Path, path: &Path) -> Option<PathBuf> {
    if !relative(path) {
        return None;
    }
    let root = root.canonicalize().ok()?;
    let path = root.join(path).canonicalize().ok()?;
    (path.starts_with(&root) && path.is_file()).then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_png_within_plugin_and_ignores_outside_image() -> std::io::Result<()> {
        let root = std::env::temp_dir().join(format!("yierbubu-prop-{}", std::process::id()));
        let plugin = root.join("plugin");
        fs::create_dir_all(plugin.join("assets"))?;
        let sample = include_bytes!("../../plugins/builtin/sleep-pillow/sleep-props.json");
        let png = include_bytes!("../../plugins/builtin/sleep-pillow/assets/sleep-pillow.png");
        fs::write(plugin.join("sleep-props.json"), sample)?;
        fs::write(plugin.join("assets/sleep-pillow.png"), png)?;
        fs::write(root.join("outside.png"), png)?;
        let mut manifest: serde_json::Value = serde_json::from_slice(sample)?;
        let mut outside = manifest["items"][0].clone();
        outside["id"] = serde_json::json!("outside");
        outside["image"]["src"] = serde_json::json!("../outside.png");
        manifest["items"].as_array_mut().unwrap().push(outside);
        fs::write(
            plugin.join("sleep-props.json"),
            serde_json::to_vec(&manifest)?,
        )?;
        let props = SleepProps::load_from(&plugin, Path::new("sleep-props.json"));
        let cleanup = fs::remove_dir_all(root);
        assert_eq!(props.items.len(), 1);
        assert_eq!(
            props.png("sleep-pillow").map(Vec::as_slice),
            Some(png.as_slice())
        );
        cleanup
    }
}
