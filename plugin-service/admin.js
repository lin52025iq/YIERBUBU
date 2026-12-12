const api = '/api/v1/admin/plugins';
const login = document.querySelector('#login');
const input = document.querySelector('#token');
const feedback = document.querySelector('#feedback');
const management = document.querySelector('#management');
const upload = document.querySelector('#upload');
const fileInput = document.querySelector('#package-file');
const list = document.querySelector('#versions');
const paging = document.querySelector('#paging');
const previous = document.querySelector('#previous');
const next = document.querySelector('#next');

let token = '';
let offset = 0;
let nextOffset = null;
let busy = false;
const statusLabels = { draft: '草稿', published: '已发布', withdrawn: '已撤回' };

function lock() {
  token = '';
  input.value = '';
  list.replaceChildren();
  fileInput.value = '';
  login.hidden = false;
  management.hidden = true;
  offset = 0;
  nextOffset = null;
}

async function request(url, { contentType, ...options } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (contentType) headers['Content-Type'] = contentType;
  const response = await fetch(url, { ...options, headers, signal: AbortSignal.timeout(20_000) });
  if (response.status === 401) lock();
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? '插件服务请求失败。');
  return data;
}

function row(plugin) {
  const item = document.createElement('li');
  item.className = 'version-row';
  const summary = document.createElement('div');
  const name = document.createElement('strong');
  const meta = document.createElement('p');
  const date = document.createElement('p');
  meta.className = date.className = 'version-meta';
  name.textContent = plugin.name;
  meta.textContent = `${plugin.id} · ${plugin.version} · ${statusLabels[plugin.status]}`;
  date.textContent = `上传于 ${new Date(plugin.uploadedAt).toLocaleString('zh-CN')}`;
  summary.append(name, meta, date);
  item.append(summary);
  const button = document.createElement('button');
  button.type = 'button';
  const published = plugin.status === 'published';
  button.textContent = published ? '撤回' : plugin.status === 'withdrawn' ? '重新发布' : '发布';
  button.addEventListener('click', () => perform(async () => {
    const endpoint = new URL(`${api}/${encodeURIComponent(plugin.id)}/${encodeURIComponent(plugin.version)}`, location.origin);
    await request(endpoint, {
      method: 'PATCH',
      contentType: 'application/json',
      body: JSON.stringify({ action: published ? 'withdraw' : 'publish' }),
    });
    feedback.textContent = published ? '版本已撤回。' : '版本已发布。';
    await showVersions(offset);
  }));
  item.append(button);
  return item;
}

async function showVersions(pageOffset) {
  const url = new URL(api, location.origin);
  url.searchParams.set('offset', String(pageOffset));
  const data = await request(url);
  offset = pageOffset;
  nextOffset = data.nextOffset;
  list.replaceChildren(...data.plugins.map(row));
  if (!data.plugins.length) {
    const empty = document.createElement('li');
    empty.textContent = '暂无插件版本。';
    list.append(empty);
  }
  paging.hidden = !offset && nextOffset === null;
}

async function perform(action) {
  if (busy) return;
  busy = true;
  feedback.textContent = '';
  for (const control of document.querySelectorAll('button, input')) control.disabled = true;
  try {
    await action();
  } catch (error) {
    feedback.textContent = error instanceof Error ? error.message : '操作失败。';
  } finally {
    busy = false;
    for (const control of document.querySelectorAll('button, input')) control.disabled = false;
    previous.disabled = !offset;
    next.disabled = nextOffset === null;
  }
}

login.addEventListener('submit', event => {
  event.preventDefault();
  void perform(async () => {
    // 令牌仅留在当前页面内存，退出管理或关闭页面后需重新输入。
    token = input.value.trim();
    input.value = '';
    try {
      await showVersions(0);
      login.hidden = true;
      management.hidden = false;
      fileInput.focus();
    } catch (error) {
      lock();
      throw error;
    }
  });
});

upload.addEventListener('submit', event => {
  event.preventDefault();
  const file = fileInput.files[0];
  if (!file || !file.name.endsWith('.yierplugin') || file.size > 8 * 1024 * 1024) {
    feedback.textContent = '请选择 8 MB 以内的 .yierplugin 文件。';
    return;
  }
  void perform(async () => {
    await request(api, { method: 'POST', contentType: 'application/octet-stream', body: file });
    fileInput.value = '';
    feedback.textContent = '安装包已保存。新版本需发布后才会进入公开目录。';
    await showVersions(0);
  });
});
document.querySelector('#logout').addEventListener('click', () => {
  lock();
  feedback.textContent = '';
  input.focus();
});
document.querySelector('#refresh').addEventListener('click', () => perform(() => showVersions(offset)));
previous.addEventListener('click', () => perform(() => showVersions(Math.max(0, offset - 50))));
next.addEventListener('click', () => {
  if (nextOffset !== null) void perform(() => showVersions(nextOffset));
});
