const fs = require('fs');
const path = require('path');

const { APP_DIR } = require('./appPaths');

const DEV_SERVER_CONFIG_KEY = 'dev_server_config';
const SHIM_DIR = path.join(APP_DIR, 'shims');

const normalizeDevServerConfig = (raw) => {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  // 默认屏蔽：dev 脚本自己弹浏览器通常不是想要的行为
  return { blockBrowserOpen: source.blockBrowserOpen !== false };
};

const shimName = () => {
  if (process.platform === 'darwin') return 'open';
  if (process.platform === 'win32') return '';
  return 'xdg-open';
};

// dev server 通过 open / xdg-open 唤起浏览器。
// 在 PATH 最前面放一个同名空壳，spawn 就会命中它而不是系统命令。
// Windows 的 opn 走 cmd /c start（内建命令），拦不到，直接跳过。
const ensureShimDir = () => {
  const name = shimName();
  if (!name) return '';
  const target = path.join(SHIM_DIR, name);
  const body = '#!/bin/sh\nexit 0\n';
  try {
    fs.mkdirSync(SHIM_DIR, { recursive: true });
    let current = '';
    try { current = fs.readFileSync(target, 'utf8'); } catch (e) { current = ''; }
    if (current !== body) fs.writeFileSync(target, body, { mode: 0o755 });
    fs.chmodSync(target, 0o755);
    return SHIM_DIR;
  } catch (e) {
    return '';
  }
};

/**
 * 在被拉起的子进程环境里屏蔽浏览器唤起。
 * BROWSER=none 覆盖 Vite 等按该变量判断的工具；
 * PATH 影子覆盖 webpack-dev-server 这类直接 spawn open 的工具。
 */
const buildBlockBrowserEnv = (baseEnv) => {
  const env = { ...(baseEnv || process.env) };
  env.BROWSER = 'none';
  const shimDir = ensureShimDir();
  if (shimDir) {
    const sep = process.platform === 'win32' ? ';' : ':';
    env.PATH = [shimDir, env.PATH || ''].filter(Boolean).join(sep);
  }
  return env;
};

module.exports = {
  DEV_SERVER_CONFIG_KEY,
  normalizeDevServerConfig,
  buildBlockBrowserEnv,
  SHIM_DIR
};
