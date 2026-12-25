// setup-workbuddy.mjs — setup 向导的 WorkBuddy 专属检测与说明（0 积分、不联网取数）
// 只探测本机 Python 是否带 PDF 解析库（子进程 importlib.util 探测），不读取/不打印任何宿主内部 token。

import {findPdfPython} from '../platforms/core/python-pdf.mjs';
import {isWorkBuddyEnv} from '../platforms/core/workbuddy-env.mjs';

/** 找能抽权利要求 PDF 的 Python（未指定 env/home 时按当前机器真实探测） */
export function detectPdfPython({env = process.env, home, platform = process.platform, spawnImpl} = {}) {
  try {
    const r = findPdfPython({env, home, platform, spawnImpl, cache: false});
    return {
      ok: Boolean(r.python),
      python: r.python,
      triedCount: r.tried.length + (r.python ? 1 : 0),
      tried: r.tried.slice(0, 6),
    };
  } catch (e) {
    return {ok: false, python: null, triedCount: 0, tried: [], reason: String(e?.message ?? e).slice(0, 80)};
  }
}

export {isWorkBuddyEnv};

/** 渲染 WorkBuddy 专属说明段（仅 WorkBuddy 环境显示，避免干扰其它终端用户） */
export function renderWorkbuddySetupSection(status = {}) {
  const mcp = status.mcp ?? {};
  const pdf = status.pdfPython ?? null;
  const localOk = Boolean(status.local?.available && status.local?.modelInstalled);
  const L = [];
  L.push('【WorkBuddy 专属说明】（检测到当前在 WorkBuddy 中运行）');
  L.push(
    `· MCP 凭证：${
      mcp.configured
        ? `已识别（来源 ${mcp.source}，不回显秘钥）。WorkBuddy 里直接配置的 sorftime MCP 也会自动尝试读取。`
        : '尚未识别到。建议写 ~/.sorftime/mcp.json（{"authorization":"秘钥"}），不要把秘钥直接贴在聊天里。'
    }`,
  );
  L.push(
    `· 权利要求 PDF 解析：${
      pdf?.ok
        ? `已找到可用 Python（${pdf.python}），自动深审抽 PDF 会用它。`
        : `没找到装 pypdf/pymupdf 的 Python！在 WorkBuddy 里默认 python 常是精简版；请设环境变量 SORFTIME_PYTHON=<你装好库的 python.exe 路径> 后再跑。`
    }`,
  );
  L.push(
    localOk
      ? '· 本地模型：已检测到本地模型，机械判断与看图优先在本机跑。'
      : '· 本地模型：未检测到。在 WorkBuddy 里让 AI 后台跑选品 + 伴跑作答（harness 文件桥在此环境默认给 15 分钟窗口，不会 30 秒超时整轮跳过）；无人伴跑想立即跳过机械判断可设 SORFTIME_CLOUD_WAIT_MS=0。',
  );
  L.push(
    '· 外观看图桥接：无本地视觉/API 时主流程只写 out/vision-bridge/<ASIN>.request.json 不等结果。WorkBuddy AI 看图写完 .result.json 后，跑这条 0 积分命令回填等级与报告（不用重跑付费轮）：',
  );
  L.push('    node selection-engine/programs/harness-bridge.mjs --apply-vision --run=<这一轮输出目录>');
  L.push(
    '· 外网网页兜底：WorkBuddy 沙箱会拦截 reg.exe 读系统代理。Google Patents / USPTO 商标网页直连不通时，先设 SORFTIME_PROXY_URL=http://127.0.0.1:端口（或 HTTPS_PROXY）再跑；Sorftime 官方 MCP 接口不受此影响。',
  );
  L.push(
    '· 伴跑挂起任务查看（0 积分）：node selection-engine/programs/harness-bridge.mjs --pending；完整说明见 docs/WorkBuddy使用指南.md',
  );
  return L;
}
