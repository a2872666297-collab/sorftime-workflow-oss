// classify.mjs — 单字段消费判定：字典直接用途 + 已核规则 + 强标签证据门槛 + 端点范围静态回退
import {
  ROLE_LABELS,
  TAG_ROLE_ORDER,
  ROLE_BY_TAG,
  TAG_LABELS,
  GENERIC_LEAVES,
  CURATED_RULES,
  matchingDictionary,
  fallbackScope,
  emptyTags,
  ruleMatches,
  evidenceForRule,
} from './rule-engine.mjs';
import {leafOf} from './identity.mjs';
import {META_LEAVES} from './rules-extra.mjs';

export function classifyField({endpoint, field, dictRules = [], sourceIndex}) {
  const tags = emptyTags();
  const rules = [];
  const dictKeys = [];
  const dictDirect = {gate: false, rank: false, report: false};
  const evidence = {};
  const notes = [];
  const leaf = leafOf(field.path);

  const base = {
    endpointKey: endpoint.key,
    tool: endpoint.toolName,
    channel: endpoint.channel,
    platform: endpoint.platform,
    scope: endpoint.scope,
    fieldPath: field.path,
    leaf,
  };

  if (endpoint.scope === 'operational' || META_LEAVES.has(leaf)) {
    tags.meta = true;
    return simpleFieldResult(base, tags, 'operational_meta', 'high', '协议/翻页/额度/运维字段，不计入选品业务维度');
  }
  if (endpoint.scope === 'out_of_scope' || endpoint.scope === 'cross_platform') {
    return simpleFieldResult(base, tags, 'unintegrated', 'high', endpoint.scopeReason);
  }
  if (endpoint.support === 'none') {
    return simpleFieldResult(
      base,
      tags,
      'unintegrated',
      'medium',
      '最近一轮与历史蓝海台账均未见调用，当前蓝海源码显式调用点也未命中（不排除动态分支；结论限本次离线证据）',
    );
  }

  applyDictionaryMatches({endpoint, field, dictRules, tags, dictKeys, dictDirect, evidence});
  applyCuratedRules({endpoint, field, sourceIndex, tags, rules, notes, evidence});
  pruneUnsupportedStrongTags(tags, dictDirect, evidence, notes);

  let fallbackRole = null;
  const explicitRole = resolveExplicitRole(endpoint, field, notes);
  if (!TAG_ROLE_ORDER.some((t) => tags[t]) && !explicitRole) {
    fallbackRole = resolveFallbackRole({endpoint, field, leaf, tags, evidence, notes, sourceIndex});
  }

  const finalFallback = explicitRole ?? fallbackRole;
  const {roles, primaryRole, hasStrong} = resolveFieldRoles(tags, explicitRole, fallbackRole);
  const confidence = resolveConfidence({dictKeys, explicitRole, rules, evidence, tags, finalFallback});
  const dictUnderreported =
    dictKeys.length > 0 &&
    ((tags.gate && !dictDirect.gate) ||
      (tags.rank && !dictDirect.rank) ||
      (tags.accounting && !dictDirect.gate && !dictDirect.rank));
  if (dictUnderreported) {
    notes.push(
      '字典 usedIn 只标了直接用途；源码核对发现该字段还经派生计算进入硬门/排序/广告账，矩阵已补标（见 roles）',
    );
  }
  if (endpoint.toolName === 'product_trend' && leaf === 'data') {
    notes.push('蓝海当前只传 type=SalesVolume；价格/排名/评论/星级等其它 type 未完成实测接入');
  }
  return {
    ...base,
    tags,
    primaryRole,
    primaryRoleLabel: ROLE_LABELS[primaryRole] ?? primaryRole,
    roles,
    hasDecisionImpact: hasStrong,
    dictionaryKeys: dictKeys,
    dictionaryUnderreported: dictUnderreported,
    rules,
    evidence,
    confidence,
    note: notes.join('；'),
  };
}

function simpleFieldResult(base, tags, primaryRole, confidence, note) {
  return {
    ...base,
    tags,
    primaryRole,
    primaryRoleLabel: ROLE_LABELS[primaryRole],
    roles: [ROLE_LABELS[primaryRole]],
    dictionaryKeys: [],
    rules: [],
    evidence: {},
    confidence,
    note,
  };
}

function applyDictionaryMatches({endpoint, field, dictRules, tags, dictKeys, dictDirect, evidence}) {
  for (const d of matchingDictionary(endpoint, field, dictRules)) {
    dictKeys.push(d.key);
    dictDirect.gate ||= d.usedIn.gate;
    dictDirect.rank ||= d.usedIn.rank;
    dictDirect.report ||= d.usedIn.report;
    tags.gate ||= d.usedIn.gate;
    tags.rank ||= d.usedIn.rank;
    tags.report ||= d.usedIn.report;
  }
  if (dictKeys.length) evidence.dictionary = dictKeys.slice();
}

function applyCuratedRules({endpoint, field, sourceIndex, tags, rules, notes, evidence}) {
  for (const rule of CURATED_RULES) {
    if (!ruleMatches(rule, endpoint, field)) continue;
    rules.push(rule.id);
    for (const [k, v] of Object.entries(rule.tags)) if (v) tags[k] = true;
    if (rule.note && !notes.includes(rule.note)) notes.push(rule.note);
    const ev = evidenceForRule(rule, sourceIndex);
    for (const [k, hits] of Object.entries(ev)) {
      if (!hits.length) continue;
      evidence[k] = evidence[k] ?? [];
      for (const h of hits) {
        if (!evidence[k].some((x) => x.file === h.file && x.line === h.line)) evidence[k].push(h);
      }
    }
  }
}

// 强标签（硬门/排序/算账/专利）必须有字典直接用途或消费代码原始字段证据；缺证据的声明不计数，只留说明
function pruneUnsupportedStrongTags(tags, dictDirect, evidence, notes) {
  for (const [tag, dictFlag] of [
    ['gate', dictDirect.gate],
    ['rank', dictDirect.rank],
    ['accounting', dictDirect.gate || dictDirect.rank],
    ['patent', false],
  ]) {
    if (tags[tag] && !dictFlag && !evidence[tag]?.length) {
      tags[tag] = false;
      notes.push(`规则声明了 ${tag}，但消费代码里未找到原始字段名证据，未计入该角色`);
    }
  }
}

function resolveExplicitRole(endpoint, field, notes) {
  let explicitRole = null;
  for (const rule of CURATED_RULES) {
    if (rule.role && ruleMatches(rule, endpoint, field)) {
      explicitRole = rule.role;
      if (rule.note && !notes.includes(rule.note)) notes.push(rule.note);
    }
  }
  return explicitRole;
}

function resolveFallbackRole({endpoint, field, leaf, tags, evidence, notes, sourceIndex}) {
  if (GENERIC_LEAVES.has(leaf) || field.positional) {
    notes.push('通用字段名/无表头列，未匹配到已核规则；静态同名不足以证明蓝海读取了它，需人工核');
    return 'unconfirmed';
  }
  const scope = fallbackScope(endpoint);
  const hits = sourceIndex.findEvidence([leaf], {areas: scope.areas, include: scope.include, limit: 4});
  if (!hits.length) {
    notes.push('端点范围内的解析/消费源码未见该字段名（静态属性名检索，不含动态下标）');
    return 'unconsumed';
  }
  const onlyReport = hits.every((h) => /report|markdown|html|render|decision|personalize/.test(h.file));
  if (onlyReport) {
    tags.report = true;
    evidence.report = hits.slice(0, 2);
    notes.push('源码仅在报告/展示处出现该字段名（静态同名定位，未核派生）');
    return null;
  }
  evidence.static = hits.slice(0, 3);
  notes.push('端点范围内源码读取/映射处出现该字段名，但未匹配到已核硬门/排序/算账/报告规则（可能为派生中间量）');
  return 'parsed_or_stored';
}

function resolveFieldRoles(tags, explicitRole, fallbackRole) {
  const roles = TAG_ROLE_ORDER.filter((t) => tags[t]).map((t) => TAG_LABELS[t]);
  const finalFallback = explicitRole ?? fallbackRole;
  if (!roles.length && finalFallback) roles.push(ROLE_LABELS[finalFallback]);
  const primaryTag = TAG_ROLE_ORDER.find((t) => tags[t]) ?? null;
  const primaryRole = primaryTag ? ROLE_BY_TAG[primaryTag] : (finalFallback ?? 'unconfirmed');
  const hasStrong = tags.gate || tags.accounting || tags.patent || tags.rank;
  return {roles, primaryRole, hasStrong};
}

function resolveConfidence({dictKeys, explicitRole, rules, evidence, tags, finalFallback}) {
  if (
    dictKeys.length ||
    explicitRole ||
    rules.some(
      () =>
        evidence.gate?.length ||
        evidence.rank?.length ||
        evidence.accounting?.length ||
        evidence.patent?.length ||
        evidence.demand?.length,
    )
  )
    return 'high';
  if (tags.report && evidence.report?.length) return 'medium';
  if (finalFallback === 'unconsumed' || finalFallback === 'parsed_or_stored') return 'medium';
  return 'low';
}
