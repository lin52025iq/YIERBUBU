use std::{env, fs, path::PathBuf};

fn embed_interactions() {
    // 扫描随应用维护的动作目录，新内置动作不用再手改 Rust 内嵌清单。
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap())
        .join("../plugins/builtin/interactions");
    let actions = root.join("actions");
    let assets = root.join("assets");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut files = fs::read_dir(actions)
        .expect("读取内置动作目录")
        .map(|entry| entry.expect("读取动作文件项").path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect::<Vec<_>>();
    if assets.is_dir() {
        collect_action_images(&assets, &mut files);
    }
    files.sort();
    let mut code = String::from("&[\n");
    for path in files {
        println!("cargo:rerun-if-changed={}", path.display());
        let name = path
            .strip_prefix(&root)
            .unwrap()
            .components()
            .map(|component| component.as_os_str().to_str().unwrap())
            .collect::<Vec<_>>()
            .join("/");
        code.push_str(&format!("    ({name:?}, include_bytes!({:?})),\n", path));
    }
    code.push_str("]");
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("interaction_files.rs");
    fs::write(output, code).expect("写入内置动作清单");
}

fn collect_action_images(dir: &std::path::Path, files: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).expect("读取内置动作素材") {
        let entry = entry.expect("读取内置动作素材文件项");
        let kind = entry.file_type().expect("读取素材文件类型");
        let path = entry.path();
        if kind.is_dir() {
            collect_action_images(&path, files);
        } else if kind.is_file() && path.extension().is_some_and(|extension| extension == "png") {
            files.push(path);
        }
    }
}

fn main() {
    embed_interactions();
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.icns");
    println!("cargo:rerun-if-changed=icons/icon.png");
    println!("cargo:rerun-if-changed=icons/yier-tray.png");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/dock_menu.m");
        cc::Build::new()
            .file("src/dock_menu.m")
            .flag("-fobjc-arc")
            .compile("pet_dock_menu");
        println!("cargo:rustc-link-lib=framework=AppKit");
    }
    tauri_build::build();
}
