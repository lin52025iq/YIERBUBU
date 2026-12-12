import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { maxPackageBytes, validatePackage } from '../plugin-service/package.mjs';

const [source, output] = process.argv.slice(2);
if (!source || !output?.endsWith('.yierplugin')) {
  console.error('用法：node scripts/package-plugin.mjs <插件目录> <安装包.yierplugin>');
  process.exitCode = 1;
} else {
  try {
    const root = resolve(source);
    const manifest = JSON.parse(await readFile(join(root, 'plugin.json'), 'utf8'));
    const files = Object.create(null);
    let total = 0;

    async function collect(dir) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        const name = relative(root, path).split(sep).join('/');
        if (entry.isDirectory()) {
          await collect(path);
          continue;
        }
        if (!entry.isFile()) throw new Error(`插件素材必须为普通文件：${name}`);
        if (name === 'plugin.json' || !/\.(json|png)$/.test(name)) continue;
        const bytes = await readFile(path);
        total += bytes.length;
        if (bytes.length > 1024 * 1024 || total > 2 * 1024 * 1024 || Object.keys(files).length >= 24) {
          throw new Error('插件素材超过大小或数量上限。');
        }
        files[name] = Array.from(bytes);
      }
    }

    await collect(root);
    // 排除无关文件，不覆盖已有安装包。
    const contents = Buffer.from(JSON.stringify({ manifest, files }));
    if (contents.byteLength > maxPackageBytes) throw new Error('插件安装包超过 8 MB。');
    validatePackage(contents);
    await writeFile(output, contents, { flag: 'wx' });
    console.log(`已生成 ${output}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
