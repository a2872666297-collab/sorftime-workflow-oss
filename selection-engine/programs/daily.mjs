// daily.mjs — 日常跑一轮
//
// 单独一个入口：机制做得再全，没人每天跑一次，等于没有。
// 这个入口只做三件事：
//   ① 按平台选一条**已验证**的默认工作流（不是最全的，是最不容易出错的）；
//   ② 给一套"花钱有上限"的默认参数（--max 卡死、侦察默认开 2 个但只多花几次调用）；
//   ③ 跑之前把预估积分打出来，超线直接拒绝（除非显式 --yes）。
//
// 用法（仓库根目录）：
//   node selection-engine/programs/daily.mjs                默认 Amazon 隐赚榜（预设 80）
//   node selection-engine/programs/daily.mjs --platform=walmart
//   node selection-engine/programs/daily.mjs --platform=tiktok --recon=3     多打探几个品（默认 2 个）
//   node selection-engine/programs/daily.mjs --platform=walmart --deep=2     扫完给前 2 个品算账（毛利 / 首单 / 回本；每个品多一次专利检索，贵）
//   node selection-engine/programs/daily.mjs --dry              只看预估，不跑
//   node selection-engine/programs/daily.mjs --help             看用法，不跑（2026-12-08 补：以前没有帮助，敲了就按默认档真跑）
//   选品登记在册的其它参数（--assume-weight-kg / --assume-fulfillment-usd / --out …）原样带给选品；不认识的直接拒绝
//
// 纪律（跟 AGENTS.md 一致）：
//   · 预估 > 1500 积分就拒绝（2026-12-09 用户定调，原 300）；要跑更重的活就走专项命令。
//   · 侦察（--recon）默认开 2 个：不开的话"首页好不好挤"那条判断线就永远没有数据。
//   · 缺数据就写缺：这个入口不替选品程序做任何兜底。
import {CREDIT_PER_CALL_ESTIMATE, CREDIT_PER_TOOL_MANIFEST, creditPerCallFor} from '../platforms/core/budget.mjs';
import {PROGRAMS} from './catalog.mjs';
import {directionWords} from './select/direction-words.mjs';
import {intArg, parseArgs} from './shared.mjs';
import {main as runMain} from './run.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

/** 这个入口自己认的参数；其余的要么是选品登记在册的（原样带给选品），要么直接拒绝 */
export const DAILY_FLAGS = Object.freeze(['platform', 'max', 'recon', 'deep', 'dry', 'yes']);

/** 选品认、但日常档不给传的：预设是日常档定好的（"一条已验证的默认"），换预设走专项命令 */
export const DAILY_REFUSED = Object.freeze({
  preset:
    '日常档的预设是按平台定好的，换预设走专项命令：node selection-engine/programs/run.mjs 1 --preset=<预设>（--help 看全部）',
});

export const DAILY_USAGE = `日常跑一轮：按平台走一条已验证的默认选品，调用上限卡死，预估超 1500 积分拒绝（显式 --yes 才跑）。
亚马逊默认初筛：40 个线索 / 11–13 个类目（2026-12-09 定的默认标准）；积分与耗时以跑前预估为准：先跑 --dry 看现算（粗估，实际以余额差为准）。

用法（仓库根目录）：
  node selection-engine/programs/daily.mjs                      默认 Amazon 隐赚榜
  node selection-engine/programs/daily.mjs --platform=walmart|shopee|temu|tiktok
  node selection-engine/programs/daily.mjs --dry                只看预估，不跑、不花积分

算账不在这一档：--deep 会被直接拒绝（--yes 也不行），因为算账会把钱吃掉、线索扫断。
算账单独跑：
  node selection-engine/programs/run.mjs dive --id=<ASIN> --keyword="<词>" --budget=500
  node selection-engine/audit/leads-pipeline.mjs --dive=N

这个入口自己认的参数：--platform --max --recon --dry --yes --help（--deep 认，但一律拒绝）
选品登记在册的其它参数（--assume-weight-kg / --assume-fulfillment-usd / --assume-ad-share / --out …）原样带给选品；
不认识的直接拒绝，不悄悄扔掉。预估只按调用次数算，没算这些参数带来的花费，实际以跑完的余额差为准。`;

/** 每个平台的日常默认：工作流编号 + 说明 + 默认调用上限 */
export const DAILY_PROFILES = Object.freeze({
  // 2026-12-09 用户定调：默认初筛标准 = 40 个线索 / 11–13 个类目（积分按调用上限 × 单价现算，不写死数字，以 --dry 现算为准）。
  // 亚马逊这一档给足 240 次调用，并用方向词反查类目（比 8 个行业直筛的池子大 4 倍）。
  amazon: {
    entry: '1',
    preset: 'selection-hidden-profit-index',
    name: '选品·隐赚指数蓝海（环节 1）',
    maxCalls: 240,
    note: '默认初筛：40 个线索、11–13 个类目；Amazon 的算账数据最全',
  },
  walmart: {
    entry: '1',
    preset: 'walmart-blue-ocean',
    name: '选品·Walmart 蓝海（环节 1）',
    maxCalls: 25,
    note: 'Walmart 没有机会榜，取品只有类目 Top100 一路',
  },
  shopee: {
    entry: '1',
    preset: 'shopee-blue-ocean',
    name: '选品·Shopee 蓝海（环节 1）',
    maxCalls: 25,
    note: 'Shopee 价格是新币，售价线不设',
  },
  temu: {
    entry: '1',
    preset: 'temu-blue-ocean',
    name: '选品·Temu 蓝海（环节 1）',
    maxCalls: 25,
    note: 'Temu 没有趋势/广告数据，只看当前销量与评价',
  },
  tiktok: {
    entry: '1',
    preset: 'tiktok-blue-ocean-creator',
    name: '选品·TikTok 蓝海与达人寻源（环节 1）',
    maxCalls: 25,
    note: '含入选品的带货达人/视频证据（每品 2 次调用）',
  },
});

/** 日常跑的积分上限：超过就不是"日常"，该走专项命令并请示（2026-12-09 从 300 放到 1500）。
 *  注意这跟"请示线"不是一回事：请示线（`CREDIT_APPROVAL_LIMIT`）2026-12-10 已放到 3000，
 *  这里卡的是"日常这一档别偷偷变重"：预估按调用上限 × 单价现算（实际以余额差为准），1500 已经很宽。 */
export const DAILY_CREDIT_CAP = 1500;

/** 每个算账的品给调用上限加几次（走势 / 1688 报价 ×2 / 专利 / 对手信号，留一点余量）。只用来定上限，不是账单 */
export const DAILY_CALLS_PER_DEEPPICK = 8;

/**
 * 组装一次日常跑的 argv（纯函数，方便单测）。
 * @param {{platform?:string, max?:number|string, recon?:number|string, deep?:number|string}} opts
 * @returns {{argv:string[], profile:object, platform:string, maxCalls:number, estimate:number}}
 */
export function dailyPlan({platform = 'amazon', max = null, recon = 2, deep = 0, withDirections = true} = {}) {
  const p = String(platform ?? 'amazon').toLowerCase();
  const profile = DAILY_PROFILES[p];
  if (!profile) throw new Error(`没有这个平台的日常档：${p}（有 ${Object.keys(DAILY_PROFILES).join(' / ')}）`);
  const reconN = recon === null || recon === undefined || recon === '' ? 0 : intArg(recon, 2);
  // --deep（2026-12-08）：扫完给前几个品算账（毛利 / 首单 / 回本）。亚马逊以外平台退货率按行业基准估、广告数据没有就只提醒，
  // 所以沃尔玛 / TikTok / Shopee / Temu 现在也算得出来（平台不回重量 / 履约费的，自己加 --assume-* 参数走专项命令）。
  const deepN = deep === null || deep === undefined || deep === '' ? 0 : intArg(deep, 0);
  // 没显式给 --max 时：日常档的上限 + 每个算账的品加 8 次调用。不加上限的话，光扫描就把次数吃光，算账一次都轮不到
  //（选品流程会给算账预留额度，但预留最多占一半，次数太少不够扫一个类目再算两个品）
  const raised = profile.maxCalls + deepN * DAILY_CALLS_PER_DEEPPICK;
  const maxCalls = max === null || max === undefined || max === '' ? raised : intArg(max, raised);
  const argv = [String(profile.entry), `--preset=${profile.preset}`, `--max=${maxCalls}`];
  if (reconN > 0) argv.push(`--recon=${reconN}`);
  if (deepN > 0) argv.push(`--deep=${deepN}`);
  // 2026-12-09：亚马逊默认走"方向词反查类目"，一次拿 11–13 个类目（8 个行业直筛只有 2 个）。
  // 用户自己给了 --term / --directions 时不再塞（由调用方把 withDirections 传 false）。
  if (p === 'amazon' && withDirections) {
    argv.push(
      `--directions=${directionWords({platform: 'amazon', site: 'US'}).join(',')}`,
      '--seeds=30',
      '--markets=12',
    );
  }
  // 侦察每品/类目各 1 次调用，预估里要把它算进去（否则"预估"就是骗人的）
  const calls = maxCalls + reconN * 2;
  // 算账的每个品多一次专利检索（按词查，清单标价里最贵的一步）：不算进去预估就是骗人的
  const estimate =
    Math.round(calls * creditPerCallFor(p)) + deepN * CREDIT_PER_TOOL_MANIFEST.patent_search_from_keyword;
  return {argv, profile, platform: p, maxCalls, deep: deepN, estimate};
}

/**
 * 把命令行分成三堆：这个入口自己认的、原样带给选品的（选品登记在册）、不认识的。
 * 2026-12-08 立的：以前除了自己那几个一律悄悄扔掉——想看用法敲了 --help，结果按默认档真跑了一轮（25 次调用）；
 * 给了 --assume-fulfillment-usd 也是给了等于没给，账照样算不出。
 * @returns {{args:object, passthrough:string[], unknown:string[], help:boolean}}
 */
export function splitDailyArgs(argv) {
  const parsed = parseArgs(argv ?? []);
  const args = {};
  const passthrough = [];
  const unknown = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (key === 'help') continue;
    if (DAILY_FLAGS.includes(key)) {
      args[key] = value;
      continue;
    }
    if (key in DAILY_REFUSED) {
      unknown.push(key);
      continue;
    }
    if (PROGRAMS.select.flags.includes(key)) {
      passthrough.push(value === true ? `--${key}` : `--${key}=${value}`);
    } else {
      unknown.push(key);
    }
  }
  const help = parsed.help === true || (argv ?? []).some((a) => a === '-h');
  return {args, passthrough, unknown, help};
}

export async function main(argv = process.argv.slice(2)) {
  const {args, passthrough, unknown, help} = splitDailyArgs(argv);
  if (help) {
    console.log(DAILY_USAGE);
    return null;
  }
  if (unknown.length > 0) {
    const why = unknown.map((k) => `--${k}（${DAILY_REFUSED[k] ?? '选品参数表里没有它'}）`).join('、');
    throw new Error(
      `日常入口不认识这些参数：${why}。它只收 ${DAILY_FLAGS.map((f) => `--${f}`).join(' / ')}，选品登记在册的参数原样带给选品；敲 --help 看用法。什么都没跑、没花积分。`,
    );
  }
  const hasOwnDirection = passthrough.some((x) => x.startsWith('--directions') || x.startsWith('--term'));
  const plan = dailyPlan({
    platform: args.platform ?? 'amazon',
    max: args.max,
    recon: args.recon,
    deep: args.deep,
    withDirections: !hasOwnDirection,
  });
  // 2026-12-09 用户定调：初筛和算账分两件事，这一档直接封死算账，没有"加 --yes 就放行"的口子。
  // 由来：真跑了一轮 25 个类目 + 算账，836 积分、20 分钟，只出 7 条线索——算账把钱吃了，初筛半路撞线。
  // 用户原话：不许跑，直接掐掉，跑了也是浪费，还被用户记恨。
  if (plan.deep > 0) {
    throw new Error(
      `这一档只做初筛，不提供算账：加 --deep 一律拒绝，--yes 也不行。算账请单独跑：node selection-engine/audit/leads-pipeline.mjs --dive=N，或 node selection-engine/programs/run.mjs dive --id=…。先扫类目、再挑品、最后算账，三步分开。`,
    );
  }
  const dry = Boolean(args.dry);
  console.log(`[daily] ${plan.platform} → No.${plan.profile.entry} ${plan.profile.name}`);
  console.log(`[daily] ${plan.profile.note}`);
  // 侦察参数是 `--recon=2` 这种带等号的形式，用 includes('--recon') 判会永远判成"没开"
  const reconArg = plan.argv.find((x) => String(x).startsWith('--recon'));
  console.log(
    `[daily] 调用上限 ${plan.maxCalls}${reconArg ? ` + 侦察 ${reconArg.replace('--recon=', '')} 个品` : '（不开侦察）'}${plan.deep > 0 ? `；扫完给前 ${plan.deep} 个品算账（每个多一次专利检索）` : '；本轮只初筛，不算账（算账单独说）'}；预估约 ${plan.estimate} 积分（按 ${creditPerCallFor(plan.platform)}/次估）`,
  );
  if (passthrough.length > 0)
    console.log(`[daily] 带给选品的参数：${passthrough.join(' ')}（预估没算它们带来的花费，以跑完的余额差为准）`);
  if (plan.estimate > DAILY_CREDIT_CAP && !args.yes) {
    throw new Error(
      `预估 ${plan.estimate} 积分超过日常线 ${DAILY_CREDIT_CAP}：日常跑不该这么贵。要跑专项就换更具体的命令，或加 --yes 明确认账`,
    );
  }
  // 2026-12-18：花钱前把预估口径和“可能选不出来”用大白话说清楚，不承诺结果（--dry 时不重复说）
  if (!dry) {
    console.log(
      '[daily] 积分说明：预估是粗估（按调用次数 × 单价），提前判不过或停线会少花；实际扣费以 Sorftime 后台余额差为准。',
    );
    console.log(
      '[daily] 结果说明：这一档只出线索、不保证选得出品，也可能一个都没有；不管选没选出来，取数花掉的积分照样扣。',
    );
  }
  if (dry) {
    console.log('[daily] --dry：只估不跑，没花任何积分');
    return null;
  }
  // 直接调统一入口：不复制一套流程，日常跑跟手动跑走同一条代码路径
  return runMain([...plan.argv, ...passthrough]);
}

export const LABEL = 'daily';

const isMain = isMainModule(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err?.message ?? err);
    process.exit(1);
  });
}

export {CREDIT_PER_CALL_ESTIMATE};
