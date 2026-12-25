// audit/dive-leads.mjs — 从合并清单里挑几条线索做深挖，再把档案并成一页账。
// 用法（仓库根）：
//   node selection-engine/audit/dive-leads.mjs --picks=out/boards/<日期>/hidden-profit-picks.json [--pick=10 | --ids=B0…,B0…] [--keywords=<json>] [--budget=3000] [--image-similar] [--buyer-questions] [--dry] [--force]
//     --pick=N    不带提醒的先、月销高的先，挑前 N 条（只是先算谁的账，不是谁更值得做）；只在线索里挑，"类目难进"那组要 --ids 点名
//     --ids=…     指定编号（线索、类目难进、备胎里的都行；五个平台的都行）
//     --keywords  {asin: "主词"} 的 json：广告费、专利、1688 搜货都按这个词；不给就用选品时类目的主词
//     --dry       只列计划，不跑
//     --force     今天已有档案的也重跑
//     --image-similar / --buyer-questions   给亚马逊的线索带上（别的平台没这两样）：图找同款约 5 分钟、提交一步约 5 积分，
//                                          小众款按类目、按词都盘不出同款的靠它；买家会问什么要等几分钟
//     --brand-profile / --ai-report / --refresh   同样只给亚马逊的线索带上：品牌画像、平台 AI 解读（提交一步计费，比较贵）、实时刷新
// 挑和并不花积分；深挖本身由深挖程序花（每条一个独立的跑，用它自己的调用上限）。一条一条来、不并发：台账和留痕都是追加写。
// 花了多少积分以跑前跑后免费查余额的差为准（积分会被仓库外的任务扣，程序的估算只当上限看）。
// 同款局面（2026-12-07 更正）：以前批量起深挖没给款式词，深挖把整个类目头部都算成了同款，"同款最高评论过万"什么类目都过线。
// 现在新起的深挖按标题里的词组自动给 --style；已有档案的用缓存里那次类目扫描的行按标题词组重新配（0 积分），前几名列出来给人看。
// 平台（2026-12-09）：每条线索按它自己的平台起深挖——卡片上的 platform 优先，没带（老清单）就回查各轮 select.json 的 meta；
// 站点取那一轮的 site。以前一律按亚马逊起，别的平台的线索根本进不了深挖。平台没记的跳过并写明。
// 对手局面（2026-12-07）：同目录有 competitors-by-word.mjs 出的 hidden-profit-picks-rivals.json（按线索自己的流量词搜出来的对手）就先用它，最直接。
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {startRun} from '../platforms/core/budget.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {fetchCreditLeft} from '../platforms/core/usage.mjs';
import {shanghaiDay} from '../programs/shared.mjs';
import {dossierFile, readDossier, renderDiveMd, summarizeDossier, verdictClass} from './dive-summary.mjs';
import {loadNodeScan, rivalStructure, sameStyleByPhrase, styleRegexOf} from './same-style.mjs';
import {flagValue, requirePicksCli} from './cli-common.mjs';

const USAGE =
  '用法：node selection-engine/audit/dive-leads.mjs --picks=out/boards/<日期>/hidden-profit-picks.json [--pick=10 | --ids=…] [--keywords=<json>] [--image-similar] [--buyer-questions] [--brand-profile] [--ai-report] [--refresh] [--dry] [--force]';
const argv = process.argv.slice(2);
const flag = (name) => flagValue(name, null, argv);
const has = (name) => argv.includes(`--${name}`);
const picksFile = flagValue('picks', null, argv);
const {picksAbs, picks} = requirePicksCli(
  readDossier,
  repoRoot,
  picksFile,
  USAGE,
  '（要先跑 consolidate-picks.mjs，它会同时出 .json）',
);
const day = picks.day;
const leads = Array.isArray(picks.leads) ? picks.leads : [];
const dry = has('dry');
const force = has('force');
const budget = flag('budget') ?? '3000';

// 挑谁：指定了就按指定；否则不带提醒的先、月销高的先
const ordered = [...leads].sort(
  (a, b) => (a.hints.length ? 1 : 0) - (b.hints.length ? 1 : 0) || (b.sales ?? 0) - (a.sales ?? 0),
);
let ids = flag('ids')
  ? flag('ids')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  : ordered.slice(0, Number(flag('pick') ?? 10)).map((x) => x.id);
ids = [...new Set(ids)];
if (!ids.length) {
  console.log('清单里没有线索可挑');
  process.exit(1);
}
const outside = ids.filter((id) => !leads.some((x) => x.id === id));
if (outside.length) console.log(`这几个不在清单的线索里，照样算：${outside.join('、')}`);

// 所有卡片：线索、类目难进、备胎、不碰、剔除、并掉的——算过账的线索后来被挪去"类目难进"的也要找得到图和类目余量
const cards = [leads, picks.crowded, picks.backups, picks.dropped, picks.cut, picks.dupes].flatMap((l) =>
  Array.isArray(l) ? l : [],
);
const findCard = (id) => cards.find((x) => x?.id === id);

// 按词找的对手（competitors-by-word.mjs 出的，同目录的 hidden-profit-picks-rivals.json）：有就用它当对手局面。
// 对手只算对口的词搜回来的（词对口不对口那边已经判过），跑偏的词带过来写进"要注意"
const rivals = readDossier(`${picksAbs.replace(/\.json$/i, '')}-rivals.json`) ?? {};
const rivalOf = (id) => {
  const r = (Array.isArray(rivals.items) ? rivals.items : []).find((x) => String(x?.asin) === String(id));
  if (!r?.words?.length) return undefined;
  return {
    words: r.words
      .filter((w) => w.onTarget !== false)
      .map((w) => ({word: w.word, volume: w.volume ?? null, scanned: w.scanned ?? null})),
    offWords: r.offWords ?? [],
    structure: r.structure ?? rivalStructure(r.rows ?? [], {asOf: new Date(), excludeId: id}),
  };
};

// 类目节点和选品时的主词：从清单并进去的那几轮 select.json 里按 ASIN 找
const meta = new Map();
for (const run of picks.runs ?? []) {
  const rep = readDossier(path.join(path.dirname(picksAbs), run.name, 'select.json'));
  for (const p of rep?.picklist ?? []) {
    if (p?.id && !meta.has(p.id)) {
      meta.set(p.id, {
        nodeId: p.nodeId ? String(p.nodeId) : null,
        mainKeyword: p.mainKeyword ?? null,
        platform: rep?.meta?.platform ?? run.platform ?? null,
        site: rep?.meta?.site ?? null,
      });
    }
  }
}
const keywords = flag('keywords') ? (readDossier(path.resolve(repoRoot, flag('keywords'))) ?? {}) : {};
const plan = ids.map((id) => {
  const card = findCard(id) ?? {id, title: id, hints: []};
  const m = meta.get(id) ?? {};
  // 平台：卡片上带的优先，其次回查到的那一轮；都没有就按编号长相猜亚马逊，猜不出就不跑（深挖不知道按哪个平台取数）
  const platform =
    String(card.platform ?? m.platform ?? (/^B0[A-Z0-9]{8}$/.test(String(id)) ? 'amazon' : '')).toLowerCase() || null;
  return {
    id,
    card,
    nodeId: m.nodeId && m.nodeId !== 'undefined' ? m.nodeId : null,
    keyword: keywords[id] ?? m.mainKeyword ?? null,
    platform,
    site: m.site ?? null,
  };
});

const today = shanghaiDay(new Date());
const diveRoot = path.join(repoRoot, 'out/dive');
// 今天没有就往前找几天（清单是哪天的和深挖是哪天的可以不是同一天）
const findDossier = (id) => {
  for (const d of [
    today,
    ...fs
      .readdirSync(diveRoot)
      .filter((x) => x < today)
      .sort()
      .reverse()
      .slice(0, 6),
  ]) {
    const file = dossierFile(path.join(diveRoot, d), id);
    if (fs.existsSync(file)) return readDossier(file);
  }
  return null;
};

console.log(`${dry ? '计划（不跑）' : '深挖'} ${plan.length} 条：${day} 的清单`);
for (const p of plan) {
  const exists = Boolean(findDossier(p.id));
  const by = rivalOf(p.id);
  console.log(
    `  ${p.id}  ${p.platform ?? '平台没记'}  主词「${p.keyword ?? '没给'}」  节点 ${p.nodeId ?? '没给'}${exists && !force ? '  （已有档案，跳过）' : ''}  ${String(p.card.title ?? '').slice(0, 50)}${by ? `  ｜按词找的对手 ${by.structure.n} 个，新面孔卖得动 ${by.structure.freshSelling ?? '缺'}` : ''}`,
  );
}
if (dry) process.exit(0);

let before = null;
let after = null;
startRun({label: 'audit:dive-leads', maxCalls: 4, platform: plan.find((p) => p.platform)?.platform ?? 'amazon'});
try {
  before = (await fetchCreditLeft()).creditLeft;
} catch (err) {
  console.log(`跑前查余额没成：${String(err?.message ?? err).slice(0, 80)}`);
}
const t0 = Date.now();
const base = picksAbs.replace(/\.json$/i, '');
const prevDive = readDossier(`${base}-dive.json`);
let ran = 0;
for (const p of plan) {
  if (findDossier(p.id) && !force) continue;
  if (!p.platform) {
    console.log(`深挖 ${p.id} 跳过：这条线索没记平台，不知道按哪个平台取数`);
    continue;
  }
  ran += 1;
  const args = [
    path.join('selection-engine', 'programs', 'dive.mjs'),
    `--id=${p.id}`,
    `--budget=${budget}`,
    `--platform=${p.platform}`,
  ];
  if (p.site) args.push(`--site=${p.site}`);
  if (p.nodeId) args.push(`--node=${p.nodeId}`);
  if (p.keyword) args.push(`--keyword=${p.keyword}`);
  // 同款盘点按款式筛：不给的话深挖会把整个类目头部都算成同款
  const style = styleRegexOf(p.card.title ?? '', {brand: p.card.brand ?? null});
  if (style) args.push(`--style=${style}`);
  // 图找同款 / 买家会问什么（2026-12-09）：命令行通道的实时任务，各要等几分钟、图搜提交一步约 5 积分；带了开关才给亚马逊的线索加
  if (has('image-similar') && p.platform === 'amazon') args.push('--image-similar');
  if (has('buyer-questions') && p.platform === 'amazon') args.push('--buyer-questions');
  if (has('brand-profile') && p.platform === 'amazon') args.push('--brand-profile');
  if (has('ai-report') && p.platform === 'amazon') args.push('--ai-report');
  if (has('refresh') && p.platform === 'amazon') args.push('--refresh');
  const t1 = Date.now();
  try {
    const stdout = execFileSync(process.execPath, args, {cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
    const line = stdout.split('\n').find((l) => l.includes('判定') || l.includes('真实调用'));
    console.log(
      `深挖 ${p.id}：${String(line ?? '')
        .replace(/^\[dive\]\s*/, '')
        .slice(0, 220)}（${Math.round((Date.now() - t1) / 1000)} 秒）`,
    );
  } catch (err) {
    const tail = `${err?.stdout ?? ''}\n${err?.stderr ?? ''}`.trim().split('\n').slice(-5).join(' ｜ ').slice(0, 400);
    console.log(`深挖 ${p.id} 没跑成：${String(err?.message ?? err).slice(0, 100)}｜${tail}`);
  }
}

try {
  after = (await fetchCreditLeft()).creditLeft;
} catch (err) {
  console.log(`跑后查余额没成：${String(err?.message ?? err).slice(0, 80)}`);
}

// 同款局面：拿缓存里那次类目扫描的行（深挖盘同款时按节点翻页存下来的），按标题词组重新配；没扫过类的就是"没盘"
const asOf = new Date();
const scanRoot = path.join(repoRoot, 'out', 'cache', 'search');
const sameStyleOf = (p) => {
  if (!p.nodeId) return undefined;
  const scan = loadNodeScan({cacheRoot: scanRoot, node: p.nodeId, asOf});
  return scan
    ? sameStyleByPhrase(scan.rows, p.card.title ?? '', {brand: p.card.brand ?? null, asOf, excludeId: p.id})
    : undefined;
};
const rows = plan.map((p) => {
  const sameStyle = sameStyleOf(p);
  const byWord = rivalOf(p.id);
  const d = findDossier(p.id);
  if (!d) {
    const row = summarizeDossier(null, p.card, {sameStyle, byWord});
    // 没有档案：账和局面都不算数，档记"没跑成"
    return {
      ...row,
      cost: {},
      flags: ['深挖没跑成，没有档案'],
      checks: [],
      errors: [],
      skipped: [],
      sameKind: 'unknown',
      sameLabel: '没盘',
      sameWhy: '没有档案',
      sameTop: [],
    };
  }
  return summarizeDossier(d, p.card, {sameStyle, byWord});
});
const delta = {
  calls: rows.reduce((s, r) => s + (r.calls ?? 0), 0),
  credits: before != null && after != null ? before - after : null,
  seconds: Math.round((Date.now() - t0) / 1000),
  before,
  after,
};
// 花了多少积分是累计实测的：这次一条都没新跑（档案都在）就沿用上次记的，别把"实扣"冲成 0
const spent = ran
  ? {
      ...delta,
      credits:
        delta.credits == null ? (prevDive?.spent?.credits ?? null) : (prevDive?.spent?.credits ?? 0) + delta.credits,
      seconds: (prevDive?.spent?.seconds ?? 0) + delta.seconds,
    }
  : (prevDive?.spent ?? delta);
fs.writeFileSync(`${base}-dive.md`, renderDiveMd(rows, {day, spent, diveDir: `out/dive/${today}`}));
const klassOf = (r) => (r.flags.includes('深挖没跑成，没有档案') ? '没跑成' : verdictClass(r));
fs.writeFileSync(
  `${base}-dive.json`,
  `${JSON.stringify(
    {
      day,
      generatedAt: new Date().toISOString(),
      spent,
      // klass = 这条算完账的档（为正 / 为正但类目难进 / 扣广告后为负 / 账不全 / 没跑成）；清单重出时按它给卡片贴"算过账"的标
      rows: rows.map((r) => ({...r, klass: klassOf(r)})),
    },
    null,
    1,
  )}\n`,
);
const tally = {};
for (const r of rows) {
  const k = klassOf(r);
  tally[k] = (tally[k] ?? 0) + 1;
}
console.log(
  `${base}-dive.md：${rows.length} 条；${Object.entries(tally)
    .map(([k, v]) => `${k} ${v}`)
    .join(
      '、',
    )}；按词找过对手的 ${rows.filter((r) => r.sameBasis === 'word').length} 条；${spent.calls} 次调用，实扣 ${spent.credits ?? '没核对'} 积分，用时 ${Math.round(spent.seconds / 60)} 分钟`,
);
