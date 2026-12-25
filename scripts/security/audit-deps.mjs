// @ts-check
// scripts/security/audit-deps.mjs — 依赖漏洞扫描（npm audit）。高危 / 严重级阻断，中低危只报告。
//
// 用法：node scripts/security/audit-deps.mjs [--registry <url>]
//   --registry  临时换 audit 用的 registry（优先级最高）
//               没给时读环境变量 NPM_AUDIT_REGISTRY，再没有就跟 npm 默认配置走
//               镜像站没实现 audit 接口时用官方源 https://registry.npmjs.org
//
// 扫根目录锁文件。
// 白名单：security/audit-allowlist.json —— 只有登记在册的高危 / 严重级漏洞不阻断。
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECTS = ['.'];
const BLOCKING = new Set(['high', 'critical']);
const SEVERITY_ORDER = ['critical', 'high', 'moderate', 'low', 'info'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// registry 会经 shell 传给 npm（Windows 上必须走 shell），所以只接受普通 http(s) 地址。
const SAFE_REGISTRY = /^https?:\/\/[A-Za-z0-9.\-:/_~]+$/;

export function loadAllowlist(file = join(repoRoot, 'security', 'audit-allowlist.json')) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const entries = Array.isArray(raw.entries) ? raw.entries : null;
  if (!entries) throw new Error('security/audit-allowlist.json 缺 entries 数组');
  for (const [i, e] of entries.entries()) {
    const {package: pkg, reason, addedAt, expiresAt} = e ?? {};
    const missing = [
      ['package', pkg],
      ['reason', reason],
      ['addedAt', addedAt],
    ].filter(([, v]) => typeof v !== 'string' || !v.trim());
    if (missing.length) {
      throw new Error(
        `白名单第 ${i + 1} 条缺 ${missing.map(([k]) => k).join('、')}（package / reason / addedAt 必填）`,
      );
    }
    if (!DATE_RE.test(addedAt)) throw new Error(`白名单第 ${i + 1} 条 addedAt 不是 YYYY-MM-DD：${addedAt}`);
    if (expiresAt !== undefined && !DATE_RE.test(expiresAt)) {
      throw new Error(`白名单第 ${i + 1} 条 expiresAt 不是 YYYY-MM-DD：${expiresAt}`);
    }
  }
  return entries;
}

function advisoryIds(vuln) {
  const ids = [];
  for (const via of vuln.via ?? []) {
    if (typeof via === 'object' && via) {
      if (via.url) ids.push(String(via.url));
      if (via.source !== undefined) ids.push(String(via.source));
      if (via.title) ids.push(String(via.title));
    }
  }
  return ids;
}

/** 白名单匹配：包名必须相同；写了 advisory 就还要命中那条公告。过期条目不生效。 */
export function matchAllowlist(vuln, entries, today = new Date().toISOString().slice(0, 10)) {
  for (const e of entries) {
    if (e.package !== vuln.name) continue;
    if (e.expiresAt && e.expiresAt < today) continue;
    if (e.advisory && !advisoryIds(vuln).some((id) => id.includes(e.advisory))) continue;
    return e;
  }
  return null;
}

function auditProject(dir, registry) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const args = ['audit', '--json'];
  if (registry) args.push(`--registry=${registry}`);
  const res = spawnSync(npmCmd, args, {
    cwd: join(repoRoot, dir),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // Windows 上直接 spawn .cmd 会被 Node 拒绝（EINVAL），必须走 shell；参数是固定值，registry 过了白名单校验。
    shell: process.platform === 'win32',
    env: {...process.env, npm_config_fund: 'false', npm_config_audit: 'false'},
  });
  if (res.error) throw new Error(`npm audit 起不来（${dir}）：${res.error.message}`);
  let report;
  try {
    report = JSON.parse(res.stdout);
  } catch {
    throw new Error(`npm audit 没返回 JSON（${dir}，exit=${res.status}）：${(res.stderr ?? '').trim().slice(0, 300)}`);
  }
  if (!report || typeof report.auditReportVersion !== 'number' || typeof report.vulnerabilities !== 'object') {
    const why = report?.message ?? report?.error?.summary ?? '返回的不是 audit 报告';
    throw new Error(`npm audit 没跑成（${dir}）：${why}`);
  }
  return report;
}

function describe(vuln) {
  const via = (vuln.via ?? [])
    .map((v) => (typeof v === 'string' ? v : `${v.title} [${v.severity}] ${v.url ?? ''}`.trim()))
    .join('；');
  const fix =
    vuln.fixAvailable === false || vuln.fixAvailable === undefined
      ? '无'
      : typeof vuln.fixAvailable === 'object'
        ? `${vuln.fixAvailable.name}@${vuln.fixAvailable.version}${vuln.fixAvailable.isSemVerMajor ? '（跨大版本）' : ''}`
        : '有';
  return `${vuln.name}｜${vuln.severity}｜${vuln.isDirect ? '直接依赖' : '间接依赖'}｜来源：${via || '（见报告）'}｜可修：${fix}`;
}

export function runAudit({registry = process.env.NPM_AUDIT_REGISTRY || null, log = console.log} = {}) {
  if (registry && !SAFE_REGISTRY.test(registry)) throw new Error('--registry 只接受普通的 http(s) 地址');
  const entries = loadAllowlist();
  const today = new Date().toISOString().slice(0, 10);
  const blocking = [];
  const lines = [];
  for (const dir of PROJECTS) {
    const label = dir === '.' ? '根目录' : dir;
    const report = auditProject(dir, registry);
    const vulns = Object.values(report.vulnerabilities ?? {});
    const counts = new Map(SEVERITY_ORDER.map((s) => [s, 0]));
    for (const v of vulns) if (counts.has(v.severity)) counts.set(v.severity, counts.get(v.severity) + 1);
    lines.push(
      `[${label}] 严重 ${counts.get('critical')}｜高危 ${counts.get('high')}｜中危 ${counts.get('moderate')}｜低危 ${counts.get('low')}`,
    );
    for (const v of vulns) {
      if (!BLOCKING.has(v.severity)) continue;
      const hit = matchAllowlist(v, entries, today);
      if (hit) {
        lines.push(
          `  白名单放行：${v.name}（${v.severity}）—— ${hit.reason}（登记于 ${hit.addedAt}${hit.expiresAt ? `，到期 ${hit.expiresAt}` : ''}）`,
        );
      } else {
        blocking.push(`[${label}] ${describe(v)}`);
      }
    }
    for (const v of vulns) if (!BLOCKING.has(v.severity)) lines.push(`  只报告：${v.name}（${v.severity}）`);
  }
  for (const line of lines) log(line);
  if (blocking.length) {
    log('');
    log(`高危 / 严重级漏洞 ${blocking.length} 处，未登记白名单，阻断：`);
    for (const b of blocking) log(`  ${b}`);
    log('处理办法：优先升级；确实暂时升不了的，登记到 security/audit-allowlist.json（写清理由与日期）。');
    return {ok: false, blocking};
  }
  log('依赖漏洞扫描通过：没有未放行的高危 / 严重级漏洞。');
  return {ok: true, blocking};
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const args = process.argv.slice(2);
  const regIdx = args.indexOf('--registry');
  const registry = regIdx >= 0 ? args[regIdx + 1] : process.env.NPM_AUDIT_REGISTRY || null;
  if ((regIdx >= 0 && !registry) || args.length > 2) {
    console.error('用法：node scripts/security/audit-deps.mjs [--registry <url>]');
    process.exit(2);
  }
  try {
    const result = runAudit({registry});
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(`依赖漏洞扫描失败：${err.message ?? err}`);
    console.error('扫不了就不放行。镜像站不支持 audit 接口时，用 --registry https://registry.npmjs.org 重跑。');
    process.exit(2);
  }
}
