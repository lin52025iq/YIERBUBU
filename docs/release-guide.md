# YIERBUBU 发版与应用内更新

`lin52025iq/YIERBUBU` 的 [Release Installers workflow](../.github/workflows/release.yml) 会在推送 `vX.Y.Z` 标签时，用 GitHub 托管的 Runner 构建 Windows x64 NSIS、macOS Universal DMG 和 Ubuntu amd64 DEB。Ubuntu 包通过 22.04 和 24.04 安装检查后，工作流汇总安装包、更新签名和 `latest.json`，再公开同一个 Release。Actions 页面手动运行只生成构建产物，供发版前检查。

## 首次配置签名

在有项目依赖的环境运行 `npx tauri signer generate -w ~/.tauri/yierbubu-updater.key`。生成文件后，将对应内容录入仓库的 Actions 设置。请保管好私钥及密码，后续版本继续使用同一对签名密钥。

| GitHub 设置 | 名称 | 值 |
| --- | --- | --- |
| [Actions Variables](https://github.com/lin52025iq/YIERBUBU/settings/variables/actions) | `TAURI_UPDATER_PUBLIC_KEY` | `.key.pub` 文件的内容 |
| [Actions Secrets](https://github.com/lin52025iq/YIERBUBU/settings/secrets/actions) | `TAURI_SIGNING_PRIVATE_KEY` | `.key` 文件的内容 |
| [Actions Secrets](https://github.com/lin52025iq/YIERBUBU/settings/secrets/actions) | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 生成私钥时设置的密码，有密码时填写 |

这里配置的是 [Tauri 更新验签](https://v2.tauri.app/plugin/updater/) 所需的密钥。操作系统安装包签名和 macOS 公证使用各平台自己的证书。发布任务使用 GitHub Actions 自带的 `GITHUB_TOKEN` 上传附件。

## 发布一个版本

1. 同步更新 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock` 中的项目版本。
2. 提交并推送发版代码。给这个提交打上同版本的标签并推送。以下以 `1.0.0` 为例。

   ```sh
   git tag -a v1.0.0 -m "YIERBUBU 1.0.0"
   git push origin v1.0.0
   ```

3. 在 [GitHub Actions](https://github.com/lin52025iq/YIERBUBU/actions) 查看运行结果。发布后，在 [最新版本](https://github.com/lin52025iq/YIERBUBU/releases/latest) 检查三端安装包和 `latest.json`。如上传失败遗留草稿，检查该标签的草稿状态并删除残留草稿后，可重新运行失败的发布任务。

## 验证客户端更新

正式客户端从 [固定清单地址](https://github.com/lin52025iq/YIERBUBU/releases/latest/download/latest.json) 检查版本。用户确认安装后，客户端按清单下载对应平台的包并验签。macOS 应用内更新下载 Universal `.app.tar.gz`，首次安装使用 DMG。客户端直接请求 GitHub，清单和更新包必须能匿名下载。

从上游版本或本地未配置更新签名的构建迁移时，请先手动安装一次本仓库的正式签名包。后续同时具备两个使用同一密钥发布的版本后，在低版本客户端打开「设置 → 版本与更新」，检查高版本、执行更新并确认重启后的版本号。
