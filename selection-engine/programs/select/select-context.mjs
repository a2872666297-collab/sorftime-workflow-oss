// programs/select/select-context.mjs — 选品入口上下文：预设/站点、命令行覆盖、适配器与卖家画像
import {narrowOf, findSelectPreset, SELECT_PRESETS, SELECT_PRESET_KEYS} from './presets.mjs';
import {resolveSite} from './sites.mjs';
import {shanghaiDay, numArg} from '../shared.mjs';
import {resolveBudgetTier, budgetTierLine} from './budget-tiers.mjs';
import {fxFreshness} from '../../economics/config.mjs';
import {createSelectAdapter} from './adapters/index.mjs';
import {validateAdapter} from './adapter.mjs';
import {loadProfileFile, resolveProfile, selectionPolicyOf} from '../seller-profile.mjs';
import {LABEL} from './select-constants.mjs';

export function resolvePresetContext(args) {
  const preset = findSelectPreset(args.preset ?? args.num);
  if (!preset) throw new Error(`没有这个选品预设：${args.preset ?? args.num}（--list 看全部）`);
  const presetKey = SELECT_PRESET_KEYS.find((k) => SELECT_PRESETS[k] === preset);
  const platform = String(args.platform ?? preset.platform);
  // 站点矩阵（2026-12-03）：按 MCP/CLI 实际支持的站点校验，不认识的直接报错并列出可选站；
  // 1688 是供货平台，没有上架选品，这里直接拒绝。
  const siteRes = resolveSite({platform, site: args.site ?? preset.site ?? null});
  if (!siteRes.ok) throw new Error(siteRes.error);
  const site = siteRes.site;

  const now = new Date();
  const day = shanghaiDay(now);
  // 种子决定"这一轮换哪批方向词、畅销榜从第几页起"。默认取时间戳 → 每轮都不一样；想复现就把报告里的 seed 传回来。
  // （方向词走验证词库时有一点例外：同一天再跑同一个种子，上一轮翻过的词被少抽、批次会变——故意的，免得连着跑重复；
  //   要原样复现就把报告口径段记的那批词用 --directions 传回来）
  const seed = String(args.seed ?? Date.now());
  const narrow = narrowOf(preset);
  const log = (msg) => console.log(`[${LABEL}] ${msg}`);
  return {preset, presetKey, platform, site, now, day, seed, narrow, log};
}

export function resolveRuntimeOptions({args, narrow, log}) {
  // 命令行一律覆盖预设；记下哪些线是命令行显式给的（非美元站点清线时不动它们）
  const flags = [
    ['price-floor', 'priceMin'],
    ['price-ceiling', 'priceMax'],
    ['review-max', 'reviewMax'],
    ['sales-floor', 'salesMin'],
    ['sales-ceiling', 'salesMax'],
    ['revenue-floor', 'revenueMin'],
    // 重量上限（2026-12-01）：抛货类目算不出到岸成本（1688 报价常没有包装重），
    // 与其事后卡在"毛利算不出"，不如进场前就把重货挡掉。单位 kg。
    // 重量上限（2026-12-01）：抛货类目算不出到岸成本（1688 报价常没有包装重），
    // 与其事后卡在"毛利算不出"，不如进场前就把重货挡掉。单位 kg。
    ['weight-max', 'weightKgMax'],
    ['fulfillment-share-max', 'fulfillmentShareMax'],
    ['fba-share-max', 'fulfillmentShareMax'], // 旧参数名照认
  ];
  const product = {...narrow.product};
  // 首单预算档（2026-12-08）：只定资金上限 + 在报告行上标超档；不把评论/重量并进硬筛。
  // 评论超档降"待核"（留差评改良的口子）、重量交履约费判、首单超档标"可分批/降起订量"，都在 flow 里标。
  const budgetTier = resolveBudgetTier(args['budget-tier'] ?? args.budget);
  if (budgetTier) log(`首单预算档：${budgetTierLine(budgetTier)}`);
  const fxAge = fxFreshness();
  if (fxAge.missing) {
    log('汇率提醒：没取到实时汇率——这次算账的人民币项会写"算不出"（要联网重跑）');
  } else if (fxAge.stale) {
    log(`汇率提醒：实时汇率快照是 ${fxAge.asOf}（${fxAge.days} 天前，超过 ${fxAge.limitDays} 天），要准就联网重跑一次`);
  }
  const explicit = new Set();
  for (const [flag, key] of flags) {
    if (args[flag] === undefined) continue;
    product[key] = numArg(args[flag], narrow.product[key]);
    explicit.add(key);
  }
  const market = {...narrow.market};
  return {product, explicit, market, budgetTier};
}

export async function createRunAdapter({args, platform, site, day, here, product, explicit, market, log}) {
  const cacheRoot = here(args.cache ?? 'out/cache');
  const managedMode = String(args.managed ?? 'all');
  const adapter = await createSelectAdapter(platform, {
    site,
    cacheRoot,
    day,
    salesFloor: product.salesMin,
    salesCeiling: product.salesMax,
    priceMin: product.priceMin,
    priceMax: product.priceMax,
    hts: args.hts ? String(args.hts) : null,
    origin: String(args.origin ?? 'CN'),
    // Temu 专用（2026-12-01）：全托管买手核价、半托管自主定价，两套账不能混算
    managed: managedMode,
  });
  const check = validateAdapter(adapter);
  if (!check.ok) throw new Error(`适配器不合格：${check.errors.join('；')}`);
  const caps = adapter.caps;
  // 售价带、月销售额线是按美元定的（《选品判据》的 $15–40）：非美元站点没有可比口径，不清掉就是把美元线硬套在别的币种上。
  // 命令行显式给了的照用；利润同理不算（到岸成本只算到美元）。
  if (adapter.currency !== 'USD') {
    for (const key of ['priceMin', 'priceMax', 'revenueMin']) if (!explicit.has(key)) product[key] = null;
    for (const key of ['priceMin', 'priceMax']) market[key] = null;
    log(
      `站点币种是 ${adapter.currency}：售价线、月销售额线按美元定的，不套用（要设就传 --price-floor/--price-ceiling/--revenue-floor）；到岸成本只算到美元，毛利不计算`,
    );
  }
  return {adapter, caps, managedMode};
}

export function resolveSelectProfile({args, preset}) {
  // 卖家画像 → 分层 → 选品思路（2026-12-02）。以前画像只在入口打印，选品程序不读它，谁来都是同一套规则；
  // 现在每次选品一开始就定画像：说过的（入口存的画像、命令行）优先，没说按"新手、无工厂、无品牌、首批 ≤$500"。
  const savedProfile = args['ignore-profile'] ? null : loadProfileFile();
  const profileInput = {...(savedProfile ?? {})};
  if (args['capital-cap'] !== undefined) profileInput.capitalCapUsd = Number(args['capital-cap']);
  if (args.factory !== undefined) profileInput.factory = args.factory === true || args.factory === 'true';
  if (args['own-brand'] !== undefined)
    profileInput.ownBrand = args['own-brand'] === true || args['own-brand'] === 'true';
  if (args['brand-authorized'] !== undefined)
    profileInput.brandAuthorized = args['brand-authorized'] === true || args['brand-authorized'] === 'true';
  const profileResolved = resolveProfile(profileInput);
  // 卖家自己给了品类词才算"点名"；热词榜、Reddit 挖出来的词是系统挑的，不算
  const typedDirections = args.directions !== undefined || (args.term !== undefined && !preset.directionsFrom);
  const policy = selectionPolicyOf(profileResolved.profile, {
    typed: typedDirections,
    allowRegulated: Boolean(args['allow-regulated']),
  });
  const savedCapital = Number(savedProfile?.capitalCapUsd);
  return {profileResolved, typedDirections, policy, savedCapital};
}
