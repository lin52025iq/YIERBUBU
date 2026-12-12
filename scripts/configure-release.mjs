import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { GITHUB_REPOSITORY, GITHUB_REF_NAME, RUNNER_TEMP, TAURI_UPDATER_PUBLIC_KEY, TAURI_SIGNING_PRIVATE_KEY } = process.env;

function json(path) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
}

const { version } = json('../package.json');
const cargo = readFileSync(new URL('../src-tauri/Cargo.toml', import.meta.url), 'utf8');
const cargoVersion = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];

if (!/^\d+\.\d+\.\d+$/.test(version) || GITHUB_REF_NAME !== `v${version}`
  || json('../src-tauri/tauri.conf.json').version !== version || cargoVersion !== version) {
  throw new Error('发布标签和 package.json、tauri.conf.json、Cargo.toml 的版本必须一致');
}
if (!GITHUB_REPOSITORY || !/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY) || !RUNNER_TEMP) {
  throw new Error('缺少 GitHub Actions 仓库信息或运行器临时目录');
}
const pubkey = TAURI_UPDATER_PUBLIC_KEY?.trim();
if (!pubkey || !/^[A-Za-z0-9+/]+={0,2}$/.test(pubkey) || !TAURI_SIGNING_PRIVATE_KEY?.trim()) {
  throw new Error('请配置由 Tauri signer 生成的公钥变量和签名私钥 Secret');
}

// 公钥和更新地址写入构建配置，私钥只留在环境变量中。
const config = {
  ...json('../src-tauri/tauri.updater.conf.json'),
  plugins: { updater: {
    pubkey,
    endpoints: [`https://github.com/${GITHUB_REPOSITORY}/releases/latest/download/latest.json`],
  } },
};
writeFileSync(join(RUNNER_TEMP, 'yierbubu-updater.json'), JSON.stringify(config));
