#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

function printUsage() {
  console.log(`用法:
  node scripts/generate-updater-manifests.mjs --dir <产物目录> [选项]

选项:
  --dir <path>           包含三端安装包及对应 .sig 文件的目录（会递归扫描）
  --out <path>           清单输出目录（默认与 --dir 相同）
  --version <x.y.z>      版本号（默认读取 package.json 中的 version）
  --tag <vX.Y.Z>         Release Tag（默认 v<version>）
  --notes <text>         更新说明文本
  --notes-file <path>    从文件读取更新说明（优先于 --notes）
  --github-repo <o/r>    GitHub 仓库（默认取 GITHUB_REPOSITORY 或 origin）
  --allow-partial        允许仅包含部分平台产物（默认要求三端齐全）
  -h, --help             显示帮助
`);
}

function parseArgs(argv) {
  const args = {
    dir: '',
    out: '',
    version: '',
    tag: '',
    notes: '',
    notesFile: '',
    githubRepo: '',
    allowPartial: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--allow-partial') {
      args.allowPartial = true;
    } else if (arg.startsWith('--')) {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error(`参数 ${arg} 缺少取值`);
      }
      i += 1;
      switch (arg) {
        case '--dir':
          args.dir = value;
          break;
        case '--out':
          args.out = value;
          break;
        case '--version':
          args.version = value;
          break;
        case '--tag':
          args.tag = value;
          break;
        case '--notes':
          args.notes = value;
          break;
        case '--notes-file':
          args.notesFile = value;
          break;
        case '--github-repo':
          args.githubRepo = value;
          break;
        default:
          throw new Error(`未知参数: ${arg}`);
      }
    } else {
      throw new Error(`无法识别的参数: ${arg}`);
    }
  }
  return args;
}

function githubRepository(explicit) {
  let repository = explicit || process.env.GITHUB_REPOSITORY;
  if (!repository) {
    try {
      const origin = execFileSync('git', ['remote', 'get-url', 'origin'], {
        cwd: repoRoot, encoding: 'utf8',
      }).trim();
      repository = origin.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+)$/i)?.[1]
        .replace(/\.git$/i, '');
    } catch {
      // 无 Git 元数据时，要求调用方显式给出仓库，避免生成指向错误发布源的清单。
    }
  }
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error('请通过 --github-repo 指定有效的 GitHub 仓库');
  }
  return repository;
}

function walkFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

function findArtifactPair(files, matcher, label) {
  const artifacts = files.filter((file) => matcher(path.basename(file)));
  if (artifacts.length === 0) return null;
  if (artifacts.length > 1) {
    throw new Error(`找到多个 ${label} 产物，请只保留当前版本:\n  ${artifacts.join('\n  ')}`);
  }
  const artifact = artifacts[0];
  const sigPath = `${artifact}.sig`;
  if (!fs.existsSync(sigPath)) {
    throw new Error(`缺少签名文件: ${sigPath}`);
  }
  const signature = fs.readFileSync(sigPath, 'utf8').trim();
  if (!signature) {
    throw new Error(`签名文件为空: ${sigPath}`);
  }
  return {
    fileName: path.basename(artifact),
    signature,
  };
}

function buildManifest({ version, notes, pubDate, pairs, buildUrl }) {
  const platforms = {};
  if (pairs.windows) {
    platforms['windows-x86_64'] = {
      signature: pairs.windows.signature,
      url: buildUrl(pairs.windows.fileName),
    };
  }
  if (pairs.macos) {
    const entry = {
      signature: pairs.macos.signature,
      url: buildUrl(pairs.macos.fileName),
    };
    platforms['darwin-aarch64'] = entry;
    platforms['darwin-x86_64'] = { ...entry };
  }
  if (pairs.linux) {
    platforms['linux-x86_64'] = {
      signature: pairs.linux.signature,
      url: buildUrl(pairs.linux.fileName),
    };
  }
  return {
    version,
    notes,
    pub_date: pubDate,
    platforms,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) {
    printUsage();
    throw new Error('必须指定 --dir <产物目录>');
  }

  const inputDir = path.resolve(args.dir);
  if (!fs.existsSync(inputDir) || !fs.statSync(inputDir).isDirectory()) {
    throw new Error(`目录不存在: ${inputDir}`);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const rawVersion = (args.version || pkg.version || '').trim();
  const version = rawVersion.replace(/^v/i, '');
  if (!version) {
    throw new Error('未能解析版本号，请通过 --version 指定');
  }
  const tag = (args.tag || `v${version}`).trim();
  const notes = args.notesFile
    ? fs.readFileSync(path.resolve(args.notesFile), 'utf8').trim()
    : args.notes.trim();

  const files = walkFiles(inputDir);
  const pairs = {
    windows: findArtifactPair(files, (name) => name.endsWith('-setup.exe'), 'Windows NSIS'),
    macos: findArtifactPair(files, (name) => name.endsWith('.app.tar.gz'), 'macOS Updater (.app.tar.gz)'),
    linux: findArtifactPair(files, (name) => name.endsWith('.deb'), 'Ubuntu Debian (.deb)'),
  };

  const missing = [];
  if (!pairs.windows) missing.push('Windows (*-setup.exe + .sig)');
  if (!pairs.macos) missing.push('macOS (*.app.tar.gz + .sig)');
  if (!pairs.linux) missing.push('Ubuntu (*.deb + .sig)');

  if (missing.length > 0 && !args.allowPartial) {
    throw new Error(`缺少以下平台产物或签名（如仅测试部分平台可加 --allow-partial）:\n  - ${missing.join('\n  - ')}`);
  }
  if (!pairs.windows && !pairs.macos && !pairs.linux) {
    throw new Error('未在目录中找到任何可用更新产物');
  }

  const repository = githubRepository(args.githubRepo);
  const pubDate = new Date().toISOString();
  const githubManifest = buildManifest({
    version,
    notes,
    pubDate,
    pairs,
    buildUrl: (fileName) =>
      `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`,
  });
  const outDir = path.resolve(args.out || inputDir);
  fs.mkdirSync(outDir, { recursive: true });

  const githubOut = path.join(outDir, 'latest.json');
  fs.writeFileSync(githubOut, `${JSON.stringify(githubManifest, null, 2)}\n`, 'utf8');
  console.log(`已生成 GitHub 清单: ${githubOut}`);
}

try {
  main();
} catch (error) {
  console.error(`生成清单失败: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
