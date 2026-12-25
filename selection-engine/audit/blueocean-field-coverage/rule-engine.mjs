// rules.mjs — 端点范围/调用证据归类 + 字段消费判定（字典直接用途 + 已核源码规则 + 端点范围静态回退）
import {DATA_DICTIONARY} from '../../programs/blueocean/data-dictionary.mjs';
import {CURATED_RULES_LISTING} from './rules-data.mjs';
import {CURATED_RULES_DOMAIN} from './rules-domain.mjs';
import {CURATED_RULES_EXTRA} from './rules-extra.mjs';
import {familyOf, leafOf} from './identity.mjs';

export const CURATED_RULES = [...CURATED_RULES_LISTING, ...CURATED_RULES_DOMAIN, ...CURATED_RULES_EXTRA];

export const ROLE_LABELS = Object.freeze({
  hard_gate: '硬门/淘汰资格',
  accounting_cost: '算账/货源/广告成本',
  patent_ip: '专利与 IP 风险',
  rank_score: '排序/参考分/模型输入',
  demand_or_model: '需求/口碑/参考信号',
  report_only: '仅报告/展示',
  link_only: '仅关联/取证标识',
  operational_meta: '协议/额度/翻页元信息',
  parsed_or_stored: '已读取/映射，未证实影响判断',
  unconfirmed: '未确认（通用字段名，需人工核）',
  unconsumed: '取回但未消费（当前蓝海源码未见）',
  unintegrated: '未接入蓝海主流程',
});

export const TAG_ROLE_ORDER = ['gate', 'accounting', 'patent', 'rank', 'demand', 'report', 'link', 'meta'];
export const ROLE_BY_TAG = {
  gate: 'hard_gate',
  accounting: 'accounting_cost',
  patent: 'patent_ip',
  rank: 'rank_score',
  demand: 'demand_or_model',
  report: 'report_only',
  link: 'link_only',
  meta: 'operational_meta',
};
export const TAG_LABELS = {
  gate: '硬门/淘汰资格',
  accounting: '算账/货源/广告成本',
  patent: '专利与 IP 风险',
  rank: '排序/参考分/模型输入',
  demand: '需求/口碑/参考信号',
  report: '仅报告/展示',
  link: '仅关联/取证标识',
  meta: '协议/额度/翻页元信息',
};
export const GENERIC_LEAVES = new Set([
  'title',
  'score',
  'name',
  'value',
  'price',
  'type',
  'id',
  'content',
  'keyword',
  'date',
  'month',
  'status',
  'url',
  'photo',
  'description',
  'asin',
  'brand',
  'category',
  'rating',
  'reviews',
  'stock',
  'weight',
  'length',
  'width',
  'height',
  'code',
  'message',
  'total',
  'group',
  'positive',
  'negative',
  'mention',
  'applicant',
  'data',
]);
// ---------- 数据字典映射 ----------
function dictToolNames(sourceTool) {
  const raw = String(sourceTool ?? '');
  if (!raw || /^derived/i.test(raw)) return [];
  const out = [];
  for (let part of raw.split(/\s*\/\s*|\s*,\s*/)) {
    part = part.replace(/[（(].*$/, '').trim();
    if (!part) continue;
    if (/^CLI\s+/.test(part)) {
      const ep = part.replace(/^CLI\s+/, '').trim();
      out.push(`cli:${ep}`);
      if (ep === 'AlexaQuestionsCollection') out.push('cli:AlexaQuestionsCollectionResultQuery');
    } else if (/^[a-z][a-z0-9_]*$/.test(part)) out.push(part);
  }
  return out;
}

function dictLeafTokens(sourceField) {
  const out = new Set();
  for (let part of String(sourceField ?? '').split(/\s*\/\s*/)) {
    part = part.replace(/[（(].*$/, '').trim();
    if (!part || /[\s=]/.test(part)) continue;
    const seg = part
      .split('.')
      .at(-1)
      .replace(/\[\]/g, '')
      .replace(/[^A-Za-z0-9_]/g, '');
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(seg) && seg !== 'derived') out.add(seg);
  }
  return [...out];
}

export function buildDictionaryRules() {
  return DATA_DICTIONARY.map((entry) => ({
    key: entry.key,
    label: entry.label,
    tools: dictToolNames(entry.source.tool),
    leafTokens: dictLeafTokens(entry.source.field),
    usedIn: {...entry.usedIn},
    sourceTool: entry.source.tool,
    sourceField: entry.source.field,
  }));
}

const DICT_POSITIONAL_ALIAS = Object.freeze({
  'cli:AsinSalesVolume': {col0: 'date', col1: 'sales', col2: 'type'},
});

export function matchingDictionary(endpoint, field, dictRules) {
  const leaf = leafOf(field.path);
  const aliasLeaf = field.positional ? (DICT_POSITIONAL_ALIAS[endpoint.toolName]?.[leaf] ?? null) : null;
  const toolNames = new Set([endpoint.toolName]);
  return dictRules.filter((d) => {
    if (!d.tools.some((t) => toolNames.has(t))) return false;
    if (d.leafTokens.includes(leaf)) return true;
    return aliasLeaf !== null && d.leafTokens.includes(aliasLeaf);
  });
}

// ---------- 静态回退范围 ----------
export const FALLBACK_SCOPE = [
  [
    /^(potential_product|product_search|product_search_from_name|product_search_from_history)$/,
    /catalog|product\.mjs|signals\.mjs|run-entry-(pick|candidate|child-sales)|rules\.mjs|select\/adapters\/amazon-helpers/,
    ['amazon', 'blueocean', 'select_adapters', 'analyzers'],
  ],
  [
    /^product_detail$/,
    /amazon-helpers|run-entry-candidate|product\.mjs|select\/adapters\/amazon/,
    ['amazon', 'blueocean', 'select_adapters'],
  ],
  [
    /^(category_report|category_search_from_product_name|category_search_from_top_node)$/,
    /market\.mjs|signals\.mjs|run-discovery|run-config|rules\.mjs/,
    ['amazon', 'blueocean'],
  ],
  [/^category_trend$/, /rules\.mjs|catalog|run-discovery|run-config/, ['amazon', 'blueocean']],
  [/^category_products$/, /competition|stage34|competition-normalize/, ['analyzers', 'blueocean']],
  [
    /^keyword_detail$/,
    /keyword\.mjs|ad-audit|entry-fallbacks|rules\.mjs|run-entry-candidate|demand-analysis/,
    ['amazon', 'blueocean'],
  ],
  [/^product_traffic_terms$/, /product\.mjs|ad-audit|rules\.mjs|run-entry-candidate/, ['amazon', 'blueocean']],
  [/^keyword_search_results$/, /keyword\.mjs|ad-audit|rules\.mjs|run-entry-candidate/, ['amazon', 'blueocean']],
  [/^keyword_trend$/, /keyword\.mjs|demand-analysis|ad-audit/, ['amazon', 'blueocean']],
  [/^product_sp_ad_structure$/, /ads\.mjs|ad-audit/, ['amazon', 'blueocean']],
  [/^product_ranking_trend_by_keyword$/, /product\.mjs|ad-audit|demand-analysis/, ['amazon', 'blueocean']],
  [
    /^(product_variations|variation_sales_trend)$/,
    /product\.mjs|child-sales|run-entry-child-sales|amazon-helpers/,
    ['amazon', 'blueocean', 'select_adapters'],
  ],
  [
    /^product_trend$/,
    /product\.mjs|run-entry-candidate|demand-analysis|run-entry-pick|signals\.mjs/,
    ['amazon', 'blueocean'],
  ],
  [
    /^product_content$/,
    /product\.mjs|amazon-helpers|entry-fallbacks|supply-join|auto-patent-deep/,
    ['amazon', 'economics', 'blueocean'],
  ],
  [
    /^(product_reviews|product_customers_say|similar_product_feature)$/,
    /product\.mjs|stage4-finalist-voice|stage34|voice|demand-evidence|analyzeCustomersSay|catalog\.mjs/,
    ['amazon', 'blueocean', 'analyzers'],
  ],
  [
    /^(patent_search_from_keyword|patent_search_from_image|patent_request)$/,
    /patent|ip-check|ip-depth|fto-triage|vision-apply|run-keyword-patent/,
    ['blueocean', 'compliance'],
  ],
  [
    /^ali1688_/,
    /ali1688|supply-join|supply-compare|supply-phase|quote-|b-grade|account/,
    ['ali1688', 'economics', 'dive', 'blueocean'],
  ],
  [
    /^seller_detail$/,
    /seller|amazon-helpers|amazon-adapter-review|dive|blueocean/,
    ['select_adapters', 'amazon', 'blueocean', 'dive'],
  ],
];

export function fallbackScope(endpoint) {
  for (const [re, include, areas] of FALLBACK_SCOPE) if (re.test(endpoint.toolName)) return {include, areas};
  return {include: null, areas: endpoint.channel === 'mcp' ? ['amazon', 'blueocean'] : ['blueocean']};
}

export function emptyTags() {
  return {
    gate: false,
    rank: false,
    accounting: false,
    patent: false,
    demand: false,
    report: false,
    link: false,
    meta: false,
  };
}

export function ruleMatches(rule, endpoint, field) {
  const m = rule.match ?? {};
  const leaf = leafOf(field.path);
  const lowerPath = field.path.toLowerCase();
  if (m.tools && !m.tools.includes(endpoint.toolName)) return false;
  const families = m.familyIn ?? m.families;
  if (families && !families.includes(endpoint.platform) && !families.includes(familyOf(endpoint.toolName)))
    return false;
  if (m.leafIn && !m.leafIn.includes(leaf)) return false;
  if (m.pathRe && !m.pathRe.test(lowerPath)) return false;
  if (m.pathNotRe && m.pathNotRe.test(lowerPath)) return false;
  return true;
}

export function evidenceForRule(rule, sourceIndex) {
  const tokens = rule.evidenceTokens ?? [];
  const areas = rule.evidenceAreas ?? null;
  const excludeReport = /report|markdown|html|render|dictionary|personalize|writeback/;
  const out = {gate: [], rank: [], accounting: [], patent: [], demand: [], report: [], link: []};
  const search = (opts) => sourceIndex.findEvidence(tokens, opts);
  if (rule.tags.gate) {
    out.gate = search({
      areas: areas ?? ['blueocean', 'analyzers', 'economics', 'dive', 'local'],
      exclude: excludeReport,
      limit: 2,
    });
  }
  if (rule.tags.rank) {
    out.rank = search({areas: areas ?? ['local', 'blueocean', 'analyzers'], exclude: excludeReport, limit: 2});
  }
  if (rule.tags.accounting) {
    out.accounting = search({
      areas: areas ?? ['blueocean', 'economics', 'dive', 'local'],
      exclude: excludeReport,
      limit: 2,
    });
  }
  if (rule.tags.patent) {
    out.patent = search({areas: areas ?? ['blueocean', 'compliance'], exclude: excludeReport, limit: 2});
  }
  if (rule.tags.demand) {
    out.demand = search({
      areas: areas ?? ['blueocean', 'local', 'analyzers', 'dive'],
      exclude: excludeReport,
      limit: 2,
    });
  }
  if (rule.tags.report) {
    out.report = search({
      areas: ['blueocean'],
      include: /report|markdown|html|personalize|writeback|render|decision|stage34|fto-triage|supply-leads/,
      limit: 2,
    });
  }
  if (rule.tags.link) {
    out.link = search({areas: areas ?? ['blueocean', 'economics', 'dive'], exclude: excludeReport, limit: 1});
  }
  return out;
}
