import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isPluginId, maxPackageBytes, validatePackage, versionParts } from './package.mjs';

const publicPath = '/api/v1/plugins';
const adminPath = '/api/v1/admin/plugins';
const pageSize = 50;
const token = process.env.YIERBUBU_PLUGIN_ADMIN_TOKEN ?? '';
if (token && !/^[A-Za-z0-9_-]{32,256}$/.test(token)) {
  throw new Error('管理员令牌须为 32 至 256 位 URL 安全字符。');
}
const digest = data => createHash('sha256').update(data).digest();
const adminHash = token ? digest(token) : null;
const port = Number(process.env.YIERBUBU_PLUGIN_PORT ?? 8788);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('插件服务端口无效。');
const databaseDir = resolve(process.env.YIERBUBU_PLUGIN_DATA_DIR ?? './.plugin-data');
mkdirSync(databaseDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(resolve(databaseDir, 'catalog.sqlite'), { timeout: 3000 });
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS plugin_versions (
    id TEXT NOT NULL, version TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL,
    major INTEGER NOT NULL, minor INTEGER NOT NULL, patch INTEGER NOT NULL,
    api_version INTEGER NOT NULL, sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL, package BLOB NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','withdrawn')),
    uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    published_at TEXT, withdrawn_at TEXT,
    PRIMARY KEY (id, version)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS plugin_public_versions ON plugin_versions (status, id, major DESC, minor DESC, patch DESC);
`);

// 旧目录保留角色包原记录，公开查询和发布操作读取这个分类。
db.exec('BEGIN IMMEDIATE');
try {
  if (!db.prepare('PRAGMA table_info(plugin_versions)').all().some(column => column.name === 'is_character')) {
    db.exec(`
      ALTER TABLE plugin_versions ADD COLUMN is_character INTEGER NOT NULL DEFAULT 0;
      UPDATE plugin_versions SET is_character = 1
      WHERE id IN ('yierbubu.character-yier', 'yierbubu.character-bubu')
        OR CASE WHEN json_valid(CAST(package AS TEXT))
           THEN json_type(CAST(package AS TEXT), '$.manifest.contributes.character') = 'text'
           ELSE 0 END;
    `);
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

const columns = `id, version, name, description, api_version AS apiVersion, sha256, bytes, status,
  uploaded_at AS uploadedAt, published_at AS publishedAt, withdrawn_at AS withdrawnAt`;
const order = 'major DESC, minor DESC, patch DESC';
const latest = db.prepare(`SELECT * FROM (
  SELECT ${columns}, ROW_NUMBER() OVER (PARTITION BY id ORDER BY ${order}) AS ranking
  FROM plugin_versions WHERE status = 'published' AND is_character = 0
) WHERE ranking = 1 ORDER BY id LIMIT ? OFFSET ?`);
const versions = db.prepare(`SELECT ${columns} FROM plugin_versions
  WHERE id = ? AND status = 'published' AND is_character = 0 ORDER BY ${order} LIMIT ? OFFSET ?`);
const adminList = db.prepare(`SELECT ${columns} FROM plugin_versions
  ORDER BY uploaded_at DESC, id, ${order} LIMIT ? OFFSET ?`);
const exact = db.prepare(`SELECT ${columns}, is_character AS isCharacter FROM plugin_versions WHERE id = ? AND version = ?`);
const download = db.prepare("SELECT package, sha256 FROM plugin_versions WHERE id = ? AND version = ? AND status = 'published' AND is_character = 0");
const insert = db.prepare(`INSERT INTO plugin_versions
  (id, version, name, description, major, minor, patch, api_version, sha256, bytes, package)
  VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id,version) DO NOTHING`);
const publish = db.prepare(`UPDATE plugin_versions SET status = 'published',
  published_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), withdrawn_at = NULL
  WHERE id = ? AND version = ? AND status != 'published' AND is_character = 0`);
const withdraw = db.prepare(`UPDATE plugin_versions SET status = 'withdrawn',
  withdrawn_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE id = ? AND version = ? AND status = 'published'`);

const adminAssets = new Map([
  ['/plugins/admin', ['admin.html', 'text/html; charset=utf-8']],
  ['/plugins/admin.js', ['admin.js', 'text/javascript; charset=utf-8']],
  ['/plugins/admin.css', ['admin.css', 'text/css; charset=utf-8']],
].map(([route, [file, type]]) => [route, { type, bytes: readFileSync(new URL(file, import.meta.url)) }]));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const reply = (response, status, data) => {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
};

function pagination(url) {
  const value = url.searchParams.get('offset') ?? '0';
  if (!/^\d{1,8}$/.test(value)) throw new HttpError(400, '分页偏移无效。');
  return Number(value);
}

function page(rows, offset, convert) {
  return {
    schemaVersion: 1,
    plugins: rows.slice(0, pageSize).map(convert),
    nextOffset: rows.length > pageSize ? offset + pageSize : null,
  };
}

function publicVersion(row) {
  const { id, name, description, version, apiVersion, sha256, bytes, publishedAt } = row;
  return { id, name, description, version, apiVersion, sha256, bytes, publishedAt };
}

function routeParameters(path, base) {
  const parts = path.slice(base.length + 1).split('/');
  if (!isPluginId(parts[0])) throw new HttpError(404, '未找到插件。');
  return parts;
}

async function readBody(request, limit, type) {
  if (request.headers['content-type']?.split(';')[0].trim() !== type) {
    throw new HttpError(415, '请求内容类型不受支持。');
  }
  if (Number(request.headers['content-length']) > limit) throw new HttpError(413, '请求文件过大。');
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '请求文件过大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function authorize(request, response) {
  if (!adminHash) throw new HttpError(503, '服务端尚未配置发布令牌。');
  const match = /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(request.headers.authorization ?? '');
  if (match && timingSafeEqual(adminHash, digest(match[1]))) return;
  response.setHeader('WWW-Authenticate', 'Bearer');
  throw new HttpError(401, '管理员令牌无效。');
}

let pendingUploads = 0;
async function upload(request, response) {
  if (pendingUploads >= 2) throw new HttpError(429, '当前有其他上传，请稍后重试。');
  pendingUploads++;
  try {
    const bytes = await readBody(request, maxPackageBytes, 'application/octet-stream');
    let manifest;
    try {
      manifest = validatePackage(bytes);
    } catch (error) {
      throw new HttpError(422, error.message);
    }
    if (manifest.contributes?.character || ['yierbubu.character-yier', 'yierbubu.character-bubu'].includes(manifest.id)) {
      throw new HttpError(422, '当前版本不开放角色包发布。');
    }
    // 校验通过的原始二进制与版本元数据一同提交，同版本始终对应相同内容。
    const { id, version, name, description, apiVersion } = manifest;
    const sha256 = digest(bytes).toString('hex');
    const result = insert.run(id, version, name, description, ...versionParts(version), apiVersion, sha256, bytes.length, bytes);
    const record = exact.get(id, version);
    if (!result.changes && record.sha256 !== sha256) {
      throw new HttpError(409, '此插件版本已存在且内容不同，请提升版本号。');
    }
    reply(response, result.changes ? 201 : 200, record);
  } finally {
    pendingUploads--;
  }
}

async function adminRequest(request, response, url) {
  authorize(request, response);
  const { pathname } = url;
  if (pathname === adminPath && request.method === 'GET') {
    const offset = pagination(url);
    return reply(response, 200, page(adminList.all(pageSize + 1, offset), offset, value => value));
  }
  if (pathname === adminPath && request.method === 'POST') return upload(request, response);
  if (pathname.startsWith(`${adminPath}/`) && request.method === 'PATCH') {
    const [id, version, ...extra] = routeParameters(pathname, adminPath);
    if (extra.length || !versionParts(version)) throw new HttpError(404, '未找到插件版本。');
    let action;
    try {
      action = JSON.parse(await readBody(request, 1024, 'application/json'))?.action;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, '无法读取发布操作。');
    }
    if (action !== 'publish' && action !== 'withdraw') throw new HttpError(400, '发布操作无效。');
    const record = exact.get(id, version);
    if (!record) throw new HttpError(404, '未找到插件版本。');
    if (action === 'publish' && record.isCharacter) throw new HttpError(409, '当前版本不开放角色包发布。');
    if (action === 'withdraw' && record.status === 'draft') throw new HttpError(409, '草稿尚未发布。');
    (action === 'publish' ? publish : withdraw).run(id, version);
    return reply(response, 200, exact.get(id, version));
  }
  throw new HttpError(404, '未找到管理接口。');
}

function catalogRequest(request, response, url) {
  response.setHeader('Access-Control-Allow-Origin', '*');
  if (request.method !== 'GET') throw new HttpError(405, '插件目录仅支持读取。');
  if (url.pathname === publicPath) {
    const offset = pagination(url);
    return reply(response, 200, page(latest.all(pageSize + 1, offset), offset, publicVersion));
  }
  const [id, first, second, ...extra] = routeParameters(url.pathname, publicPath);
  if (first === 'versions' && !second && !extra.length) {
    const offset = pagination(url);
    return reply(response, 200, page(versions.all(id, pageSize + 1, offset), offset, publicVersion));
  }
  if (second === 'download' && !extra.length && versionParts(first)) {
    const asset = download.get(id, first);
    if (!asset) throw new HttpError(404, '此版本未发布或已撤回。');
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${id}-${first}.yierplugin"`,
      'Content-Length': asset.package.byteLength,
      'X-Plugin-SHA256': asset.sha256,
    });
    response.end(asset.package);
    return;
  }
  throw new HttpError(404, '未找到插件。');
}

const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const url = new URL(request.url, 'http://localhost');
    const asset = adminAssets.get(url.pathname);
    if (asset && request.method === 'GET') {
      response.writeHead(200, {
        'Content-Type': asset.type,
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      });
      return response.end(asset.bytes);
    }
    if (url.pathname === '/plugins/health' && request.method === 'GET') return reply(response, 200, { ready: true });
    if (url.pathname === adminPath || url.pathname.startsWith(`${adminPath}/`)) return await adminRequest(request, response, url);
    if (url.pathname === publicPath || url.pathname.startsWith(`${publicPath}/`)) return catalogRequest(request, response, url);
    throw new HttpError(404, '未找到服务入口。');
  } catch (error) {
    if (!(error instanceof HttpError)) console.error('插件服务请求失败', error);
    if (!response.headersSent && !response.destroyed) {
      // 拒绝上传时关闭连接，避免未读完的请求体继续占用服务。
      if (!request.complete) response.setHeader('Connection', 'close');
      reply(response, error instanceof HttpError ? error.status : 500,
        { error: error instanceof HttpError ? error.message : '插件服务暂不可用。' });
    }
  }
});

server.listen(port, process.env.YIERBUBU_PLUGIN_HOST ?? '127.0.0.1', () => {
  console.info(`插件目录服务监听端口 ${port}`);
});
