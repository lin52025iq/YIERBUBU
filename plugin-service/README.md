# 插件目录与发布服务

服务独立于陪伴中继。管理页位于 `/plugins/admin`。具备发布令牌的管理员可上传 `.yierplugin` 草稿，查看各版本，然后发布或撤回。重复上传相同版本与相同内容可安全重试。同一版本的内容变更需要使用新版本号。客户端目录只展示已发布且适用于当前应用的插件。已入库的角色包会保留发布记录，当前版本的公开目录略过这些包。

## 启动与部署

- 本地要求 Node.js 24.19 或以上。在仓库根目录运行 `npm run plugin-service`，默认监听 `127.0.0.1:8788`。通过环境配置 `YIERBUBU_PLUGIN_ADMIN_TOKEN` 可启用管理接口，令牌为 32 至 256 个 URL 安全字符。令牌应保存在部署环境的秘密配置里。留空时仅提供公开读取接口。
- 同机 Docker 部署使用本目录的 `compose.yaml`，同一项目内运行两个容器。插件目录与协同中继可分别启动、升级和回退。沿用现有 Compose 项目名和 `catalog` 数据卷。
- Caddy 与两个容器加入 `caddy_default`。将 [路由片段](Caddyfile.routes) 引入 `pets.lin52025i.top` 的现有站点块。切换前先检查新容器的 `/companion/health`，再替换旧的 `/ws` 代理规则并保留原公网地址。已有中继 `/health` 按该站点原配置处理。回退时恢复旧的代理上游即可。
- 插件列表、下载和发布接口走 `yierbubu-plugin-service:8788`。协同配置 `/companion/config.json` 与 WebSocket `/ws`、`/companion/ws` 走 `yierbubu-companion:8787`。配置接口只返回公开 WSS 地址，由 `YIERBUBU_COMPANION_PUBLIC_WSS` 设置。修改此地址仅影响用户主动选择的官方中继，已保存的地址继续生效。
- 配置的 `YIERBUBU_PLUGIN_DATA_DIR`（Docker 中为 `/data`）应可写并使用持久卷。SQLite 同时保存版本记录与限长的安装包，确保记录和下载内容一同提交。备份时使用 SQLite 一致性备份或在服务停止后备份整个数据目录。

## 可用入口

| 入口 | 用途 |
| --- | --- |
| `GET /api/v1/plugins` | 获取每个插件当前已发布的最高版本，按页返回 |
| `GET /api/v1/plugins/<id>/versions` | 查看插件的已发布版本 |
| `GET /api/v1/plugins/<id>/<version>/download` | 下载已发布的安装包，响应包含 SHA-256 |
| `GET /api/v1/admin/plugins` | 使用令牌查看草稿、已发布和已撤回版本 |
| `POST /api/v1/admin/plugins` | 使用令牌以 `application/octet-stream` 上传安装包 |
| `PATCH /api/v1/admin/plugins/<id>/<version>` | 使用令牌发布或撤回版本 |
| `GET /plugins/health` | 检查插件服务启动状态 |

桌宠在线目录可浏览和下载安装包。下载后通过「从安装包安装」主动安装。SHA-256 用于内容校验，客户端自动安装需另接入发布签名验证。
