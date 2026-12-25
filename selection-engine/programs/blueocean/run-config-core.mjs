// run-config-core.mjs — 蓝海主程序的配置解析（纯判定层加载 → 档位/数量 → 站点/画像/汇率）
// （2026-12-18 从 blueocean.mjs 拆出；2026-12-25 子步骤拆到 run-config-helpers.mjs，行为不变）
import {hasArg} from './run-cli.mjs';
import {mod} from './run-paths.mjs';
import {
  attachSuggestedDirections,
  loadRulesAndPlaybooks,
  parseScanArgNumbers,
  readProfileInput,
  resolvePlaybookLines,
  resolveSiteAndFx,
} from './run-config-helpers.mjs';

/**
 * 2026-12-19 复评补：把显式参数/打法落成入口策略 overrides（带实际值，公式与 loadConfigGates 的 P_* 一致）。
 * MODE 或显式给了该条 → 用 RESOLVED.lines；否则用画像 POLICY；变体另认自述/JSON 显式给的约束。
 */
export function buildEntryPolicyOverrides({
  mode = null,
  flagOn = () => false,
  resolvedLines = {},
  policyBase = {},
  variationExplicit = false,
} = {}) {
  const overrides = {};
  const pick = (flag, lineKey, baseKey) => (mode || flagOn(flag) ? resolvedLines[lineKey] : policyBase[baseKey]);
  if (mode || flagOn('age-max-months'))
    overrides.ageMaxMonths = {value: pick('age-max-months', 'ageMaxMonths', 'ageMaxMonths')};
  if (mode || flagOn('price-min') || flagOn('price-max'))
    overrides.priceBand = {
      value: {
        min: pick('price-min', 'priceMin', 'priceMin'),
        max: pick('price-max', 'priceMax', 'priceMax'),
      },
    };
  if (mode || flagOn('sales-min') || flagOn('sales-max'))
    overrides.salesBand = {
      value: {
        min: pick('sales-min', 'salesMin', 'salesMin'),
        max: pick('sales-max', 'salesMax', 'salesMax'),
      },
    };
  if (variationExplicit || flagOn('max-variations'))
    overrides.maxVariationCount = {value: policyBase.maxVariationCount ?? null};
  return overrides;
}

async function resolvePolicyForProfile({PROFILE, POLICY_BASE, PROFILE_BASE, MODE, RESOLVED, WANT}) {
  // 画像驱动入口门槛策略（2026-12-19）：先算确定性底线，再让 agent 在画像能力上限内决定每条门槛
  // hard/soft 与阈值 + 理由；超上限/无能力放宽一律驳回，模型没跑成回退固定底线。
  let POLICY = POLICY_BASE;
  let ENTRY_POLICY = null;
  // 2026-12-19 复评补：显式参数/打法覆盖的入口门槛由用户定死，agent 不得改软或放宽；
  // 覆盖值必须是实际生效的 P_*（MODE/命令行优先），不能只填画像底线。
  const variationExplicit =
    hasArg('max-variations') ||
    PROFILE.parsed?.constraints?.maxVariationCount !== undefined ||
    Object.prototype.hasOwnProperty.call(PROFILE_BASE.constraints ?? {}, 'maxVariationCount');
  const ENTRY_OVERRIDES = buildEntryPolicyOverrides({
    mode: MODE,
    flagOn: hasArg,
    resolvedLines: RESOLVED.lines,
    policyBase: POLICY_BASE,
    variationExplicit,
  });
  try {
    const {runEntryPolicyAgent} = await import(mod('selection-engine/programs/blueocean/entry-policy.mjs'));
    const {runTask: runPolicyTask} = await import(mod('selection-engine/local/tasks.mjs'));
    const resolved = await runEntryPolicyAgent({
      profile: PROFILE,
      policy: POLICY_BASE,
      runTask: (name, input, opts) => runPolicyTask(name, input, opts),
      log: (...a) => console.log(...a),
      overrides: ENTRY_OVERRIDES,
    });
    POLICY = resolved.policy;
    ENTRY_POLICY = resolved.entryPolicy;
  } catch (e) {
    console.log(`画像入口策略：回退固定规则（${String(e?.message ?? e).slice(0, 100)}）`);
  }
  // 没加 --mode、也没手点参数时，用画像算出来的数；加了档位/手点参数，以显式给的为准
  let want = WANT;
  if (!hasArg('want') && !MODE) want = POLICY.want;
  return {POLICY, ENTRY_POLICY, WANT: want};
}

export async function loadConfigCore() {
  const rules = await loadRulesAndPlaybooks();
  const {MODE, SEASON_OFF, RESOLVED} = resolvePlaybookLines(rules);
  const scan = parseScanArgNumbers(MODE, rules.MODE_QUANTITY);
  const site = await resolveSiteAndFx();
  const {PROFILE_INPUT, PROFILE_BASE} = readProfileInput(site.SITE, site.CAPITAL_CAP_CNY);
  const {
    profile: PROFILE,
    policy: POLICY_BASE,
    assumptions: PROFILE_ASSUMPTIONS,
  } = site.buildProfileFull(PROFILE_INPUT);
  attachSuggestedDirections(PROFILE, site.SITE, site.suggestDirections, site.tabooHits);
  const {POLICY, ENTRY_POLICY, WANT} = await resolvePolicyForProfile({
    PROFILE,
    POLICY_BASE,
    PROFILE_BASE,
    MODE,
    RESOLVED,
    WANT: scan.WANT,
  });
  // 2026-12-23 用户定调：方向词 / 类目数不再隐藏收窄成 20 / 30。方向词数按预算算（run-setup 调 resolveScanCounts），
  // 类目数回默认 100，实际验多少由 run-discovery 按预算 40% 截断并打印。
  const SITE_LABEL = {US: '美国站', GB: '英国站', DE: '德国站'}[site.SITE];

  return {
    ...rules,
    MODE,
    SEASON_OFF,
    RESOLVED,
    ...scan,
    WANT,
    INDEX_SITES: site.INDEX_SITES,
    SITE: site.SITE,
    CUR: site.CUR,
    buildProfileFull: site.buildProfileFull,
    suggestDirections: site.suggestDirections,
    tabooHits: site.tabooHits,
    variationLimitReason: site.variationLimitReason,
    cnyPerCurrency: site.cnyPerCurrency,
    LIVE_FX: site.LIVE_FX,
    USD_CNY_RATE: site.USD_CNY_RATE,
    CAPITAL_CAP_CNY: site.CAPITAL_CAP_CNY,
    PROFILE,
    POLICY,
    ENTRY_POLICY,
    PROFILE_ASSUMPTIONS,
    SITE_LABEL,
  };
}
