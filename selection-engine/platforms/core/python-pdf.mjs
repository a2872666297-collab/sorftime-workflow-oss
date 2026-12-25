// python-pdf.mjs — PDF 文字抽取的 Python 解释器自动发现（2026-12-24）
//
// 背景：在 WorkBuddy 等 AI harness 里，`python` 常常指向 harness 自带的精简解释器（没装 pypdf/pymupdf），
// 而客户机器上自己装的 Python 在 %LOCALAPPDATA%/Programs/Python/Python3xx/python.exe 里。
// 这里只做本机候选枚举 + `importlib.util.find_spec` 探测（不联网、不装包），找到第一个装了 PDF 库的即用并缓存。

import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

export const PDF_LIB_PROBE_CODE =
  'import importlib.util as u,sys; sys.exit(0 if (u.find_spec("pymupdf") or u.find_spec("pypdf")) else 3)';

let cachedPdfPythonBin = null;

/** 清理解释器缓存（测试或进程内换环境时用） */
export function resetPdfPythonCache() {
  cachedPdfPythonBin = null;
}

/** 数字版本号倒序排序 Python314 / Python312 目录名 */
function comparePythonDirDesc(a, b) {
  const na = Number(String(a).replace(/\D/g, '')) || 0;
  const nb = Number(String(b).replace(/\D/g, '')) || 0;
  return nb - na || String(b).localeCompare(String(a));
}

/**
 * 候选解释器（顺序即优先级；去重）：
 * 环境变量 SORFTIME_PYTHON → SORFTIME_PDF_PYTHON → python → py(仅 Windows) → python3 → 本机用户目录安装的各版本 Python。
 */
export function pdfPythonCandidates({
  env = process.env,
  platform = process.platform,
  home = env.USERPROFILE || env.HOME || '',
} = {}) {
  const out = [];
  const push = (v) => {
    if (typeof v !== 'string' || !v.trim()) return;
    const s = v.trim();
    const key = platform === 'win32' ? s.toLowerCase() : s;
    if (!out.some((x) => (platform === 'win32' ? x.toLowerCase() : x) === key)) out.push(s);
  };
  push(env.SORFTIME_PYTHON);
  push(env.SORFTIME_PDF_PYTHON);
  push('python');
  if (platform === 'win32') push('py');
  push('python3');
  const localAppData = env.LOCALAPPDATA || (home ? join(home, 'AppData', 'Local') : '');
  if (localAppData) {
    const pyRoot = join(localAppData, 'Programs', 'Python');
    try {
      const dirs = readdirSync(pyRoot, {withFileTypes: true})
        .filter((d) => d.isDirectory() && /^Python\d+/i.test(d.name))
        .map((d) => d.name)
        .sort(comparePythonDirDesc);
      for (const name of dirs) {
        const exe = join(pyRoot, name, 'python.exe');
        if (existsSync(exe)) push(exe);
      }
    } catch {
      /* 目录不存在就跳过 */
    }
  }
  return out;
}

/** 探测某个 Python 是否装有 pymupdf 或 pypdf（只查模块规格，不导入重库、不联网） */
export function probePdfPython(py, {spawnImpl = spawnSync} = {}) {
  try {
    const r = spawnImpl(py, ['-c', PDF_LIB_PROBE_CODE], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    });
    return !r.error && r.status === 0;
  } catch {
    return false;
  }
}

/**
 * 找到第一个装了 PDF 库的 Python。
 * 显式传 candidates 或 spawnImpl 时不读写进程缓存（测试可完全隔离）；默认调用启用缓存加速。
 */
export function findPdfPython({
  env = process.env,
  home,
  platform = process.platform,
  spawnImpl,
  candidates,
  cache,
} = {}) {
  const useCache = cache ?? (!candidates && !spawnImpl);
  if (useCache && cachedPdfPythonBin) return {python: cachedPdfPythonBin, tried: [], cached: true};
  const list = candidates ?? pdfPythonCandidates({env, home, platform});
  const tried = [];
  for (const py of list) {
    const ok = probePdfPython(py, spawnImpl ? {spawnImpl} : {});
    if (ok) {
      if (useCache) cachedPdfPythonBin = py;
      return {python: py, tried, cached: false};
    }
    tried.push(py);
  }
  return {python: null, tried, cached: false};
}

/** 把 execFileSync 抛出的错误压成一行人话（不再被长命令路径截断、丢失 stderr 根因） */
export function shortExecError(e) {
  if (e?.stderr !== undefined && e?.stderr !== null) {
    const raw = String(e.stderr).trim();
    if (raw) {
      const lines = raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('File ') && !l.startsWith('Traceback'));
      const last = lines[lines.length - 1] ?? raw.split(/\r?\n/).pop() ?? raw;
      return `${e.status !== undefined && e.status !== null ? `退出码 ${e.status}：` : ''}${last.slice(-160)}`;
    }
  }
  if (e?.code === 'ENOENT') return '解释器不存在（ENOENT）';
  if (e?.signal) return `PDF 抽取被终止/超时（${e.signal}）`;
  if (e?.name === 'PDFPythonNotFoundError' || (e?.message && !String(e.message).startsWith('Command failed:'))) {
    return String(e.message ?? e).slice(0, 220);
  }
  return `PDF 抽取退出码 ${e?.status ?? '异常'}（stderr 为空）`;
}
