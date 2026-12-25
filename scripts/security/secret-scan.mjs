// @ts-check
// scripts/security/secret-scan.mjs — 密钥扫描（gitleaks）。发现即阻断，扫不了也不放行。
//
// 用法：
//   node scripts/security/secret-scan.mjs --staged    提交钩子：只扫本次暂存内容
//   node scripts/security/secret-scan.mjs --history   云端检查：扫整个仓库 + 全部历史（git log --all）
//
// gitleaks 来源：环境变量 GITLEAKS_BIN 指定的文件，否则用 PATH 里的 gitleaks。
// 规则集：官方默认规则 + 仓库根目录 .gitleaks.toml 里的精确放行项。
import {spawnSync} from 'node:child_process';

const INSTALL_HINT = [
  '没找到 gitleaks，密钥扫描跑不了，本次不放行。',
  '装法（任选其一，装完确认 gitleaks version 能跑）：',
  '  winget install Gitleaks.Gitleaks',
  '  scoop install gitleaks',
  '  或到 https://github.com/gitleaks/gitleaks/releases 下载对应平台的包，解压后把 gitleaks 的路径写进环境变量 GITLEAKS_BIN。',
].join('\n');

/**
 * 跑一次密钥扫描。
 * @param {{mode?: 'staged'|'history', cwd?: string, env?: NodeJS.ProcessEnv, log?: (msg: string) => void}} [opts]
 * @returns {{ok: boolean, reason: string, exitCode: number|null}}
 */
export function runSecretScan({mode, cwd = process.cwd(), env = process.env, log = console.log} = {}) {
  if (mode !== 'staged' && mode !== 'history') throw new Error(`未知扫描模式：${mode}`);
  const fromEnv = Boolean(env.GITLEAKS_BIN);
  const bin = fromEnv ? env.GITLEAKS_BIN : 'gitleaks';
  const args = ['git', '--redact', '--no-banner', '--verbose', '--exit-code', '1'];
  args.push(mode === 'staged' ? '--staged' : '--log-opts=--all');
  const res = spawnSync(bin, args, {cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  const spawnError = /** @type {NodeJS.ErrnoException} */ (res.error);
  if (res.error && spawnError.code === 'ENOENT') {
    if (fromEnv) log(`GITLEAKS_BIN 指向的文件不存在或不可执行：${env.GITLEAKS_BIN}`);
    log(INSTALL_HINT);
    return {ok: false, reason: 'gitleaks-missing', exitCode: null};
  }
  if (res.error) {
    log(`gitleaks 起不来：${res.error.message}`);
    return {ok: false, reason: 'gitleaks-error', exitCode: null};
  }
  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`.trimEnd();
  if (out) log(out);
  if (res.status === 0) {
    log(
      mode === 'staged'
        ? '密钥扫描通过：本次暂存内容里没有疑似密钥。'
        : '密钥扫描通过：整个仓库与全部历史里没有疑似密钥。',
    );
    return {ok: true, reason: 'clean', exitCode: 0};
  }
  if (res.status === 1) {
    log('');
    log('发现疑似密钥，已阻断。位置与规则见上面的输出（值已打码）。');
    log('确属误报的，按 .gitleaks.toml 顶部说明处理；不要靠跳过这一步放行。');
    return {ok: false, reason: 'leaks-found', exitCode: 1};
  }
  log(`gitleaks 异常退出（exit=${res.status}），扫描结果不可信，按失败处理。`);
  return {ok: false, reason: 'gitleaks-error', exitCode: res.status};
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const args = process.argv.slice(2);
  const mode = args.includes('--staged') ? 'staged' : args.includes('--history') ? 'history' : null;
  if (!mode || args.length !== 1) {
    console.error('用法：node scripts/security/secret-scan.mjs --staged | --history');
    process.exit(2);
  }
  const result = runSecretScan({mode});
  process.exit(result.ok ? 0 : 1);
}
