// setup.mjs — 新用户向导：检查环境 + 用大白话说明要配什么、积分怎么花（0 积分、不取数）
//
// 用法（仓库根目录）：
//   node selection-engine/programs/setup.mjs
//   node selection-engine/programs/setup.mjs --help
//   node selection-engine/programs/setup.mjs --mcp-auth=<秘钥>    把 MCP 秘钥写进 ~/.sorftime/mcp.json（会留在命令行历史，建议用交互方式）
//   node selection-engine/programs/setup.mjs --ai                 交互配置云端 AI（也可以直接 --ai-base-url= --ai-model= --ai-key=）
//
// 纪律：本程序不调用 Sorftime 接口、不花积分；探测本地模型只连本机 llama-server；不打印任何 key。

import {isMainModule} from '../platforms/core/is-main.mjs';
import {mcpConfigPaths, readMcpAuth, repoRoot, writeMcpConfig} from '../platforms/core/mcp.mjs';
import {renderWorkbuddySetupSection} from './setup-workbuddy.mjs';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

export const SETUP_USAGE = `初次使用向导（0 积分、不取数）：检查环境，用大白话告诉你还缺什么、去哪拿、积分怎么花。

用法（仓库根目录）：
  node selection-engine/programs/setup.mjs                       检查并显示配置向导
  node selection-engine/programs/setup.mjs --mcp-auth=<秘钥>     把 Sorftime MCP 秘钥写进 ~/.sorftime/mcp.json（不回显；会留在命令行历史）
  node selection-engine/programs/setup.mjs --ai                  交互配置云端 AI（OpenAI 兼容接口）
  node selection-engine/programs/setup.mjs --ai-base-url=<地址> --ai-model=<模型名> --ai-key=<key>
  node selection-engine/programs/setup.mjs --no-interactive      不提问，只打印检查结果
  node selection-engine/programs/setup.mjs --help

它会检查：Node 版本、依赖、Sorftime MCP 凭证、sorftime-cli（可选）、本地模型（可选）、云端 AI（可选）。
本命令不发任何 Sorftime 请求、不花积分。
提示：秘钥建议用交互粘贴（运行向导时不带参数）或写进配置文件；命令行传参会留在 shell 历史里。`;
export const SOURCE_LABEL = Object.freeze({
  env: '环境变量',
  codex: '~/.codex/config.toml',
  file: '~/.sorftime/mcp.json',
  'workbuddy-env': 'WorkBuddy 会话内已配的 MCP',
  'workbuddy-file': 'WorkBuddy mcp.json',
});
/** 项目要求的 Node 版本（读 .nvmrc，不写死） */
export function readRequiredNode(root = repoRoot) {
  try {
    return readFileSync(join(root, '.nvmrc'), 'utf8').trim().replace(/^v/, '');
  } catch {
    return null;
  }
}
/** Node 版本检查：不同就提醒，不拦路（有没有问题由后面的检查说话） */
export function nodeCheck({version = process.versions.node, required = readRequiredNode()} = {}) {
  const cur = String(version ?? '').replace(/^v/, '');
  if (!required) return {ok: true, status: '未知要求', detail: `当前 Node v${cur}（项目没写 .nvmrc）`};
  const ok = cur === required;
  return {
    ok,
    status: ok ? '正常' : '版本不同',
    detail: ok ? `Node v${cur}` : `当前 Node v${cur}，项目指定 v${required}（见 .nvmrc）；版本不同可能能跑，但没验证过`,
  };
}
export function dependenciesInstalled({root = repoRoot} = {}) {
  return existsSync(join(root, 'node_modules'));
}
export function aiConfigPath({env = process.env, home = env.USERPROFILE ?? env.HOME ?? ''} = {}) {
  return env.SORFTIME_AI_CONFIG || join(home, '.sorftime', 'ai.json');
}
/** setup 向导用：写云端 AI 配置到 ~/.sorftime/ai.json（不打印 key） */
export function writeAiConfig({baseUrl, model, apiKey, env = process.env, home} = {}) {
  const url = String(baseUrl ?? '')
    .trim()
    .replace(/\/+$/, '');
  const m = String(model ?? '').trim();
  const key = String(apiKey ?? '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('云端 AI 地址要以 http:// 或 https:// 开头，没写入');
  if (!m) throw new Error('云端 AI 模型名不能为空，没写入');
  if (!key) throw new Error('云端 AI 的 key 不能为空，没写入');
  if (/[\r\n]/.test(key)) throw new Error('云端 AI 的 key 里不能有换行，没写入');
  const file = aiConfigPath({env, home});
  mkdirSync(join(file, '..'), {recursive: true});
  writeFileSync(file, `${JSON.stringify({base_url: url, api_key: key, model: m}, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return file;
}
/**
 * 收集当前配置状态（只读、不打印值；探测本地模型可注入假的，方便离线测试）
 * @returns {Promise<object>}
 */
export async function collectStatus({env = process.env, home, root = repoRoot, localProbe = null} = {}) {
  const node = nodeCheck({version: process.versions.node, required: readRequiredNode(root)});
  const deps = dependenciesInstalled({root});
  const mcpFound = readMcpAuth({env, home});
  const mcp = {configured: Boolean(mcpFound.auth), source: mcpFound.source};
  let cli;
  try {
    const cliMod = await import('../platforms/core/cli.mjs');
    cli = {installed: Boolean(cliMod.cliAvailable()), profile: cliMod.currentProfile(), error: null};
  } catch (e) {
    cli = {installed: false, profile: null, error: String(e?.message ?? e).slice(0, 120)};
  }
  let local = {
    available: false,
    modelInstalled: false,
    model: env.SORFTIME_LOCAL_MODEL ?? 'qwen4',
    reason: null,
  };
  if (env.SORFTIME_LOCAL_DISABLED === '1') {
    local.reason = '已关闭本地模型探测（SORFTIME_LOCAL_DISABLED=1）';
  } else if (typeof localProbe === 'function') {
    try {
      local = {...local, ...(await localProbe())};
    } catch (e) {
      local.reason = String(e?.message ?? e).slice(0, 120);
    }
  } else {
    try {
      const localMod = await import('../platforms/core/local.mjs');
      const r = await localMod.localAvailable({timeoutMs: 1200, refetch: true});
      local = {
        available: Boolean(r?.available),
        modelInstalled: Boolean(r?.modelInstalled),
        model: r?.model ?? local.model,
        reason: r?.reason ?? null,
      };
    } catch (e) {
      local.reason = deps ? String(e?.message ?? e).slice(0, 120) : '依赖没装（先 npm ci）';
    }
  }
  let cloud = {configured: false, model: null, source: null, off: false};
  try {
    const cloudMod = await import('../platforms/core/cloud-ai.mjs');
    const homeDir = home ?? env.USERPROFILE ?? env.HOME ?? '';
    const c = cloudMod.cloudAiConfig({env, file: env.SORFTIME_AI_CONFIG || join(homeDir, '.sorftime', 'ai.json')});
    cloud = {configured: Boolean(c.configured), model: c.model || null, source: c.source ?? null, off: Boolean(c.off)};
  } catch (e) {
    cloud.error = deps ? String(e?.message ?? e).slice(0, 120) : '依赖没装（先 npm ci）';
  }
  const bridge = {enabled: String(env.SORFTIME_CLOUD_FALLBACK ?? '').toLowerCase() !== 'off'};
  const {detectPdfPython, isWorkBuddyEnv} = await import('./setup-workbuddy.mjs');
  const pdfPython = detectPdfPython({env, home});
  const workbuddy = isWorkBuddyEnv(env);
  return {node, deps, mcp, cli, local, cloud, bridge, pdfPython, workbuddy};
}
/** 跑一轮大概要多少积分（能现算的现算，算不了的指向 --dry） */
export async function costRows() {
  const rows = [
    {
      scene: '看能力菜单 / 自检 / 预估',
      cmd: 'run.mjs --menu；daily.mjs --dry',
      credits: '0',
      where: '不调用 Sorftime 接口',
    },
  ];
  try {
    const {dailyPlan} = await import('./daily.mjs');
    const {creditPerCallFor} = await import('../platforms/core/budget.mjs');
    const plan = dailyPlan({platform: 'amazon'});
    rows.push({
      scene: '日常选品初筛（Amazon 默认档）',
      cmd: 'daily.mjs',
      credits: `预估约 ${plan.estimate}（按 ${creditPerCallFor('amazon')} 积分/次粗估，提前判不过会少花；实际以余额差为准）`,
      where: '方向词反查类目、拉榜、详情、反查词等真实取数；只出线索、不算账',
    });
  } catch {
    rows.push({
      scene: '日常选品初筛（Amazon 默认档）',
      cmd: 'daily.mjs --dry',
      credits: '以 --dry 打印为准',
      where: '真实取数按次扣积分',
    });
  }
  rows.push({
    scene: '蓝海选品（更全，也更贵）',
    cmd: 'run.mjs blueocean …',
    credits: '按 --credit-budget 设的硬上限花，用完就停',
    where: '类目验证、拉品、广告账、关键词/外观专利，每一步按接口单价扣',
  });
  rows.push({
    scene: '单品深挖（算账）',
    cmd: 'run.mjs dive --id=<ASIN> --keyword="<词>" --max=40',
    credits: '按 --max 设的调用上限粗估（默认 40 次；--budget 是库存资金预算，不是调用上限）',
    where: '详情、走势、同款、专利、1688 报价等',
  });
  return rows;
}
/** 常见收费项：数字从 budget.mjs 单价表现取，不手写 */
export async function unitPriceRows() {
  const budget = await import('../platforms/core/budget.mjs');
  const measured = budget.CREDIT_PER_TOOL ?? {};
  const manifest = budget.CREDIT_PER_TOOL_MANIFEST ?? {};
  const list = [
    ['商品详情', 'product_detail', measured.product_detail],
    ['类目报告', 'category_report', measured.category_report],
    ['隐赚指数榜', 'potential_product', measured.potential_product],
    ['类目走势', 'category_trend', measured.category_trend],
    ['商品评论', 'product_reviews', measured.product_reviews],
    ['专利按词检索', 'patent_search_from_keyword', manifest.patent_search_from_keyword],
    ['专利图搜', 'patent_search_from_image', manifest.patent_search_from_image],
    ['专利状态核实', 'patent_request', manifest.patent_request],
  ];
  return list
    .filter(([, , price]) => Number.isFinite(Number(price)))
    .map(([name, tool, price]) => ({name, tool, price: Number(price)}));
}
export function displayWidth(s) {
  let w = 0;
  for (const ch of String(s ?? '')) {
    w += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch)
      ? 2
      : 1;
  }
  return w;
}
export function padCell(s, width) {
  const text = String(s ?? '');
  return text + ' '.repeat(Math.max(0, width - displayWidth(text)));
}
/** 简单文本表格（中文按两格宽对齐） */
export function textTable(headers, rows) {
  const all = [headers, ...rows].map((r) => r.map((c) => String(c ?? '')));
  const widths = headers.map((_, i) => Math.max(...all.map((r) => displayWidth(r[i]))));
  const line = (r) => `| ${r.map((c, i) => padCell(c, widths[i])).join(' | ')} |`;
  const sep = `|-${widths.map((w) => '-'.repeat(w)).join('-|-')}-|`;
  return [line(all[0]), sep, ...all.slice(1).map(line)].join('\n');
}
export const oneLine = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
function setupRequiredRows({node, deps, mcp, cli}) {
  return [
    ['Node.js', node.status, node.detail],
    ['项目依赖', deps ? '已安装' : '没装', deps ? 'node_modules 在' : '在项目目录运行 npm ci（先装好 Node）'],
    [
      'Sorftime MCP 凭证（必需）',
      mcp.configured ? '已配置' : '还没有',
      mcp.configured ? `来源：${SOURCE_LABEL[mcp.source] ?? mcp.source}` : '去 sorftime.com 登录后获取，下面有步骤',
    ],
    [
      'sorftime-cli（可选）',
      cli.installed ? (cli.profile ? '已装并配了账户' : '已装，还没配账户') : '没装',
      cli.installed
        ? `账户 profile：${cli.profile ?? '未配置'}`
        : '不装也能跑，只走 MCP；想补 Amazon 深度/批量数据再装',
    ],
  ];
}

function setupOptionalRows({local, cloud, bridge, pdfPython}) {
  return [
    [
      '本地 AI 模型（可选）',
      local.available && local.modelInstalled ? '可用' : local.available ? '本地模型服务在，模型没装' : '没用',
      local.available && local.modelInstalled
        ? `llama-server + ${local.model}`
        : local.available
          ? `没找到模型 ${local.model}：给 llama-server 加 --alias ${local.model}，或用 SORFTIME_LOCAL_MODEL 指到已有模型`
          : `没检测到${local.reason ? `（${oneLine(local.reason)}）` : ''}`,
    ],
    [
      '云端 AI（可选）',
      cloud.configured ? '已配置' : cloud.off ? '已关闭' : '没配置',
      cloud.configured
        ? `模型 ${cloud.model ?? '（未写）'}（来源：${cloud.source === 'env' ? '环境变量' : '~/.sorftime/ai.json'}）`
        : '纯命令行想全自动时可配；在 AI harness 里跑不配也可以',
    ],
    [
      'harness 里的 AI 补做',
      bridge.enabled ? '可用' : '已关闭',
      bridge.enabled ? '在 AI harness 里跑时自动把机械小任务交给它作答，不用另配 key' : 'SORFTIME_CLOUD_FALLBACK=off',
    ],
    ...(pdfPython
      ? [
          [
            '权利要求 PDF 解析 Python',
            pdfPython.ok ? '可用' : '没找到',
            pdfPython.ok ? pdfPython.python : '请装 pypdf 或设 SORFTIME_PYTHON',
          ],
        ]
      : []),
  ];
}

function buildSetupTodo({node, deps, mcp, cli, local, cloud}) {
  const todo = [];
  let requiredMissing = false;
  if (!node.ok) {
    requiredMissing = true;
    todo.push(`· Node 版本：${node.detail}。`);
  }
  if (!deps) {
    requiredMissing = true;
    todo.push('· 依赖没装：在项目目录运行 npm ci。');
  }
  if (!mcp.configured) {
    requiredMissing = true;
    todo.push('· 【必需】Sorftime MCP 凭证还没配：');
    todo.push('    1) 打开 Sorftime 官网 https://sorftime.com 登录；');
    todo.push(
      '    2) 进入 Sorftime Enterprise Solutions 中心，开通并激活 MCP 服务，拿到 MCP 秘钥（即 Authorization 的值）；',
    );
    todo.push('    3) 重新运行本向导，按提示粘贴秘钥（屏幕不回显）；也可以自己写进文件：');
    todo.push(`       ${mcpConfigPaths().file}，内容 {"authorization": "你的秘钥"}`);
    todo.push(
      '       （也认 ~/.codex/config.toml 的 [mcp_servers.sorftime.http_headers] Authorization，或环境变量 SORFTIME_MCP_AUTH）',
    );
    todo.push('    说明：真实取数会按次消耗 Sorftime 账号里的积分，具体价格和余额以 Sorftime 后台为准。');
  }
  if (!cli.installed) {
    todo.push('· 【可选】sorftime-cli 没装：想补 Amazon 的深度/批量数据时再装：');
    todo.push(
      '    npm install -g sorftime-cli，然后从 Sorftime 后台拿 Account-SK，运行：sorftime add myaccount 你的Account-SK',
    );
    todo.push('    不装也能跑，只走 MCP。');
  } else if (!cli.profile) {
    todo.push(
      '· 【可选】sorftime-cli 装了但还没配账户：运行 sorftime add myaccount 你的Account-SK（Account-SK 在 Sorftime 后台）。',
    );
  }
  if (local.available && !local.modelInstalled) {
    todo.push(
      `· 【可选】本地模型服务在，但没找到模型 ${local.model}：看 llama-server 启动参数的 --alias，或用 SORFTIME_LOCAL_MODEL 指定已有模型。`,
    );
  }
  if (!cloud.configured && !local.available) {
    todo.push('· 【可选】本地模型和云端 AI 都没配——不配也能跑，只是少数机械小任务会换个做法：');
    todo.push(
      '    - 在 AI harness 里跑：默认把任务写成文件，交给 harness 里的 AI 作答，不用另外的 key（token 未计量）；',
    );
    todo.push(
      '    - 纯命令行想全自动：配一个 OpenAI 兼容的云端 AI：node selection-engine/programs/setup.mjs --ai（会问地址/模型名/key，key 不回显），',
    );
    todo.push('      或自己设 SORFTIME_AI_BASE_URL / SORFTIME_AI_KEY / SORFTIME_AI_MODEL，或写 ~/.sorftime/ai.json；');
    todo.push(
      '    - 都想省：起本机 llama-server 加载默认模型 qwen4（SORFTIME_LOCAL_URL / SORFTIME_LOCAL_MODEL 可改），就回本机跑。',
    );
    todo.push('    - 两样都没有（纯命令行）：这些小步骤跳过，报告里会如实写明，不假装做过。');
  }
  if (todo.length === 0) todo.push('✅ 都配好了，没有要补的。');
  else if (!requiredMissing) todo.unshift('✅ 必需项都配好了，可以直接开跑。下面只是还没配的可选项（不配也能跑）：');
  return todo;
}

/** 生成给新用户看的向导文本（纯函数：只接状态与价格表，不读环境变量） */
export function renderSetup(status, {costs = [], units = []} = {}) {
  const {node, deps, mcp, cli, local, cloud, bridge} = status;
  const L = [];
  L.push('==================================================');
  L.push(' Sorftime 全自动化工作流 · 初次使用向导');
  L.push('==================================================');
  L.push('');
  L.push('这个项目能做什么：');
  L.push('  · 用 Sorftime 的数据帮你选品、看市场、给单品算账、查合规和专利线索');
  L.push('  · 在 AI harness 里，你直接用大白话说想干什么，AI 来跑程序；也可以自己敲命令');
  L.push('  · 它只做数据整理和判断参考：不保证选出品，不保证赚钱，所有决策仅供参考');
  L.push('');
  L.push('一、环境检查（本命令不取数、不花积分）');
  const statusRows = [
    ...setupRequiredRows({node, deps, mcp, cli}),
    ...setupOptionalRows({local, cloud, bridge, pdfPython: status.pdfPython}),
  ];
  L.push(textTable(['检查项', '状态', '说明'], statusRows));
  L.push('');
  if (status.workbuddy) {
    L.push(...renderWorkbuddySetupSection(status), '');
  }

  L.push('二、还缺什么、怎么补');
  L.push(...buildSetupTodo({node, deps, mcp, cli, local, cloud}));
  L.push('');

  L.push('三、积分和 token：跑之前先看（所有真实取数按次扣 Sorftime 积分）');
  if (costs.length)
    L.push(
      textTable(
        ['场景', '怎么跑', '大概要花多少积分', '花在哪'],
        costs.map((r) => [r.scene, r.cmd, r.credits, r.where]),
      ),
    );
  if (units.length) {
    L.push('');
    L.push('常见收费项（来自程序内置单价表，会变；准确数以 Sorftime 后台为准）：');
    L.push(
      textTable(
        ['项目', '接口名', '每次约几积分'],
        units.map((r) => [r.name, r.tool, r.price]),
      ),
    );
  }
  L.push('');
  L.push('积分规则（不重要可以跳过）：');
  L.push('  · 每次真实取数按次扣积分；程序跑前会先打印预估上限，能算的都按接口单价估，不是账单。');
  L.push('  · 实际扣了多少，以跑前跑后的 Sorftime 后台余额差为准。');
  L.push('  · 结果不保证：可能一个合格候选都没有，也可能有；没选出来时取数花掉的积分照样扣、不会退。');
  L.push('  · 让 AI 跑之前，先让它用大白话说清“预计花多少、花在哪、最坏结果是什么”，你同意了再花钱。');
  L.push(
    '  · Token：本地模型和云端 API 的 token 按实际回包统计并写进报告；harness 里的 AI 补做拿不到实报数，会标“未计量”。',
  );
  L.push('');

  L.push('四、下一步（先做不花积分的事）');
  L.push('  node selection-engine/programs/run.mjs --menu      看它一共能干什么');
  L.push('  node selection-engine/programs/daily.mjs --dry     看日常选品这一轮预计花多少积分（只估不跑）');
  L.push('  node selection-engine/programs/run.mjs ask "帮我选品"  只出计划不花积分（加 --run 才真跑）');
  L.push('  想正式跑：先看 daily.mjs 的预估，同意后再运行 node selection-engine/programs/daily.mjs');
  L.push('  跑完看报告：out/ 下的 md 和 report.html（网页版，直接双击用浏览器打开）');
  L.push('');
  L.push('提醒：所有结果只是数据整理和判断参考，不构成盈利承诺，也不代替律师、会计等专业意见。');
  return L.join('\n');
}
/** 未知参数回显前先脱敏：秘钥类参数与不像开关的值一律不显示内容 */
export function maskSensitiveArg(a) {
  const s = String(a ?? '');
  if (s.startsWith('--')) {
    const eq = s.indexOf('=');
    // 任何不认识的 --name=value 都只留参数名，不显示值（可能是用户写错名字的 key）
    if (eq >= 0) return `${s.slice(0, eq)}=<已隐藏>`;
    return s;
  }
  return '<值已隐藏>';
}

/** 解析 setup 的参数（只认这几个；不认识的直接拒绝） */
export function parseSetupArgs(argv = []) {
  const out = {
    help: false,
    ai: false,
    interactive: true,
    mcpAuth: null,
    aiBaseUrl: null,
    aiModel: null,
    aiKey: null,
    unknown: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const s = String(argv[i]);
    if (s === '--help' || s === '-h') out.help = true;
    else if (s === '--ai') out.ai = true;
    else if (s === '--no-interactive') out.interactive = false;
    else if (s.startsWith('--mcp-auth=')) out.mcpAuth = s.slice('--mcp-auth='.length);
    else if (s.startsWith('--ai-base-url=')) out.aiBaseUrl = s.slice('--ai-base-url='.length);
    else if (s.startsWith('--ai-model=')) out.aiModel = s.slice('--ai-model='.length);
    else if (s.startsWith('--ai-key=')) out.aiKey = s.slice('--ai-key='.length);
    else if (s === '--mcp-auth' || s === '--ai-key') {
      // 空格写法不是合法用法：这个参数名和后面紧跟的任意内容都当秘钥处理，不显示
      out.unknown.push(`${s}（后面的值已隐藏）`);
      if (i + 1 < argv.length) i += 1;
    } else out.unknown.push(maskSensitiveArg(s));
  }
  return out;
}
export function askLine(question) {
  const rl = createInterface({input: process.stdin, output: process.stdout});
  return new Promise((resolve) => rl.question(question, (ans) => (rl.close(), resolve(ans))));
}
export function askHidden(question) {
  const rl = createInterface({input: process.stdin, output: process.stdout, terminal: true});
  // 不回显输入内容（秘钥）；提示语自己打
  rl._writeToOutput = () => {};
  process.stdout.write(question);
  return new Promise((resolve) =>
    rl.question('', (ans) => {
      rl.close();
      process.stdout.write('\n');
      resolve(ans);
    }),
  );
}
export async function main(argv = process.argv.slice(2)) {
  const args = parseSetupArgs(argv);
  if (args.help) {
    console.log(SETUP_USAGE);
    return null;
  }
  if (args.unknown.length) {
    throw new Error(`setup 不认识这些参数：${args.unknown.join(' ')}（--help 看用法）。什么都没做、没花积分。`);
  }
  const notes = [];
  if (args.mcpAuth !== null) {
    const file = writeMcpConfig({authorization: args.mcpAuth});
    notes.push(`已保存 Sorftime MCP 凭证到 ${file}（不回显内容）`);
  }
  const aiFlags = [args.aiBaseUrl, args.aiModel, args.aiKey];
  if (aiFlags.some((v) => v !== null)) {
    const missing = ['--ai-base-url', '--ai-model', '--ai-key'].filter((_, i) => aiFlags[i] === null);
    if (missing.length) throw new Error(`云端 AI 配置缺 ${missing.join('、')}，三个都要给，没写入。`);
    const file = writeAiConfig({baseUrl: args.aiBaseUrl, model: args.aiModel, apiKey: args.aiKey});
    notes.push(`已保存云端 AI 配置到 ${file}（不回显 key）`);
  }
  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (args.ai && !tty) {
    throw new Error(
      '--ai 交互配置需要能输入的终端。没有终端时请用 --ai-base-url=... --ai-model=... --ai-key=...，或把配置写进 ~/.sorftime/ai.json / 设环境变量。什么都没做、没花积分。',
    );
  }
  if (tty && args.interactive) {
    const before = readMcpAuth();
    if (!before.auth) {
      const yes = await askLine('要不要现在填 Sorftime MCP 秘钥？(y/N)：');
      if (/^y/i.test(String(yes).trim())) {
        const val = await askHidden('把秘钥粘贴进来后按回车（屏幕不会显示）：');
        if (String(val).trim()) {
          const file = writeMcpConfig({authorization: val});
          notes.push(`已保存 Sorftime MCP 凭证到 ${file}（不回显内容）`);
        } else notes.push('没输入内容，跳过');
      }
    }
    if (args.ai) {
      const baseUrl = await askLine('云端 AI 地址（OpenAI 兼容，例：https://api.deepseek.com/v1）：');
      const model = await askLine('模型名（例：deepseek-chat）：');
      const key = await askHidden('API key（粘贴后回车，屏幕不会显示）：');
      const file = writeAiConfig({baseUrl, model, apiKey: key});
      notes.push(`已保存云端 AI 配置到 ${file}（不回显 key）`);
    }
  }
  const status = await collectStatus({});
  const [costs, units] = await Promise.all([costRows(), unitPriceRows()]);
  if (notes.length) console.log(`${notes.join('\n')}\n`);
  console.log(renderSetup(status, {costs, units}));
  return status;
}
export const LABEL = 'setup';

const isMain = isMainModule(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error(err?.message ?? err);
    process.exit(1);
  });
}
