// report.mjs — 字段覆盖矩阵的汇总、补维建议（仅建议，不改判据）与 Markdown 阅读版
import {ROLE_LABELS} from './rules.mjs';

const SUPPORT_ORDER = {latest: 0, historical: 1, conditional: 2, none: 3, not_applicable: 4};
const DECISION_ROLES = new Set(['hard_gate', 'accounting_cost', 'patent_ip', 'rank_score']);
const hasDocInfo = (e) => Boolean(e.hasDocSection || (e.docFiles?.length ?? 0) > 0);
const ROLE_ORDER = [
  'hard_gate',
  'accounting_cost',
  'patent_ip',
  'rank_score',
  'demand_or_model',
  'report_only',
  'link_only',
  'parsed_or_stored',
  'unconfirmed',
  'unconsumed',
  'unintegrated',
  'operational_meta',
];
const pct = (a, b) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');
const esc = (s) =>
  String(s ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
const trunc = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n)}…` : String(s ?? ''));
const countBy = (arr, fn) => {
  const out = {};
  for (const x of arr) {
    const k = fn(x);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
};
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]));

function fieldEvidenceText(f) {
  const parts = [];
  if (f.dictionaryKeys?.length) parts.push(`字典:${f.dictionaryKeys.join(',')}`);
  for (const k of ['gate', 'rank', 'accounting', 'patent', 'demand', 'report', 'link', 'static']) {
    const hit = f.evidence?.[k]?.[0];
    if (hit) parts.push(`${k}:${hit.token ? `${hit.token}@` : ''}${hit.file}:${hit.line}`);
  }
  return parts.join('；');
}

function sampleText(f) {
  const type = (f.types ?? []).join('|') || (f.observed ? '—' : '仅文档');
  if (!f.observed) return `${type}（未观测）`;
  const smp = (f.samples ?? []).map((s) => (typeof s === 'string' ? trunc(s, 36) : JSON.stringify(s))).join(', ');
  return `${type}｜${trunc(smp, 60)}`;
}

export function summarizeMatrix({endpoints, fields, calls, rawStats, seriesStats, universe, sourceIndex}) {
  const inScope = endpoints.filter((e) => e.scope === 'in_scope');
  const active = inScope.filter((e) => e.support !== 'none');
  const unintegrated = inScope.filter((e) => e.support === 'none');
  const inScopeFields = fields.filter((f) => f.scope === 'in_scope');
  const activeFields = inScopeFields.filter((f) => f.endpointSupport !== 'none');
  const byRoleActive = countBy(activeFields, (f) => f.primaryRole);
  const byRoleAll = countBy(inScopeFields, (f) => f.primaryRole);
  const decisionFields = activeFields.filter((f) => f.hasDecisionImpact);
  const tagCounts = {};
  for (const t of ['gate', 'rank', 'accounting', 'patent', 'demand', 'report', 'link', 'meta']) {
    tagCounts[t] = activeFields.filter((f) => f.tags[t]).length;
  }
  const noDirect = activeFields.filter((f) => !f.hasDecisionImpact);
  const unobservedActive = active.filter((e) => e.fieldCount === 0);
  return {
    endpoints: {
      total: endpoints.length,
      mcpTotal: endpoints.filter((e) => e.channel === 'mcp').length,
      cliTotal: endpoints.filter((e) => e.channel === 'cli').length,
      byScope: sortObj(countBy(endpoints, (e) => e.scope)),
      bySupport: sortObj(countBy(endpoints, (e) => e.support)),
      observedAny: endpoints.filter((e) => e.observedSamples > 0).length,
      withFieldsAny: endpoints.filter((e) => e.fieldCount > 0).length,
      inScopeTotal: inScope.length,
      inScopeActive: active.length,
      inScopeUnintegrated: unintegrated.length,
      inScopeObserved: inScope.filter((e) => e.observedSamples > 0).length,
      inScopeNoFields: inScope.filter((e) => e.fieldCount === 0).length,
      inScopeNoFieldsWithDoc: inScope.filter((e) => e.fieldCount === 0 && hasDocInfo(e)).length,
      inScopeNoFieldsNoDoc: inScope.filter((e) => e.fieldCount === 0 && !hasDocInfo(e)).length,
      inScopeActiveNoFields: unobservedActive.length,
      inScopeActiveNoFieldsList: unobservedActive.map((e) => e.displayName).sort(),
      inScopeBySupport: sortObj(countBy(inScope, (e) => e.support)),
      activeBySupport: sortObj(countBy(active, (e) => e.support)),
      otherSiteTotal: endpoints.filter((e) => e.scope === 'other_blueocean_site').length,
      outOfScopeTotal: endpoints.filter((e) => e.scope === 'out_of_scope').length,
      operationalTotal: endpoints.filter((e) => e.scope === 'operational').length,
      crossPlatformTotal: endpoints.filter((e) => e.scope === 'cross_platform').length,
    },
    fields: {
      allTotal: fields.length,
      inScopeTotal: inScopeFields.length,
      inScopeObserved: inScopeFields.filter((f) => f.observed).length,
      inScopeDocOnly: inScopeFields.filter((f) => !f.observed).length,
      unintegratedFields: inScopeFields.filter((f) => f.endpointSupport === 'none').length,
      activeTotal: activeFields.length,
      activeObserved: activeFields.filter((f) => f.observed).length,
      activeDocOnly: activeFields.filter((f) => !f.observed).length,
      decisionImpact: decisionFields.length,
      noDirectDecision: noDirect.length,
      decisionSharePct: activeFields.length
        ? Number(((decisionFields.length / activeFields.length) * 100).toFixed(1))
        : null,
      reportOnly: byRoleActive.report_only ?? 0,
      parsedOrStored: byRoleActive.parsed_or_stored ?? 0,
      unconfirmed: byRoleActive.unconfirmed ?? 0,
      unconsumed: byRoleActive.unconsumed ?? 0,
      byRoleActive: Object.fromEntries(ROLE_ORDER.filter((r) => byRoleActive[r]).map((r) => [r, byRoleActive[r]])),
      byRoleAll: Object.fromEntries(ROLE_ORDER.filter((r) => byRoleAll[r]).map((r) => [r, byRoleAll[r]])),
      tagCounts,
      dictionaryUnderreported: fields.filter((f) => f.dictionaryUnderreported).length,
      dictionaryUnderreportedFields: fields.filter((f) => f.dictionaryUnderreported).map((f) => f.id),
    },
    inputs: {
      latestRunId: calls.latestRunId,
      latestOutDir: calls.latestRun?.outDir ?? null,
      latestGeneratedAt: calls.latestRun?.generatedAt ?? null,
      latestLedgerRows: calls.latestRows,
      historicalUsRuns: calls.historicalRuns,
      historicalLedgerRows: calls.historicalRows,
      rawLog: rawStats,
      series: seriesStats,
      sourceFiles: sourceIndex.files,
      toolSnapshot: universe.snapshotFile,
      cliResources: universe.resourcesLabel,
      mcpToolsInSnapshot: universe.mcpNames.length,
      cliDocEndpoints: universe.cliDocs.size,
      cliLedgerStats: calls.cliStats ?? null,
    },
    warnings: calls.warnings ?? [],
  };
}

function endpointTableLines(list, fields) {
  const L = [];
  L.push(
    '| 端点 | 通道 | 平台/站点 | 支持状态 | 台账调用(最近/历史) | 有效样本 | 字段(观测/仅文档) | 参与判断字段 | 需求/参考 | 仅报告 | 已映射未证实 | 未消费 | 未确认 |',
  );
  L.push('| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const e of list) {
    const fs = fields.filter((f) => f.endpointKey === e.key);
    const c = (r) => fs.filter((f) => f.primaryRole === r).length;
    L.push(
      `| ${esc(e.displayName)} | ${e.channel.toUpperCase()} | ${esc(e.platform)} / ${esc(e.siteScope)} | ${esc(e.supportLabel)} | ${e.latestCalls}/${e.historicalCalls} | ${e.observedSamples} | ${e.fieldCount} (${e.observedFieldCount}/${e.docOnlyFieldCount}) | ${e.decisionFieldCount} | ${c('demand_or_model')} | ${c('report_only')} | ${c('parsed_or_stored')} | ${c('unconsumed')} | ${c('unconfirmed')} |`,
    );
  }
  return L;
}

function fieldTableLines(fs) {
  const L = [
    '| 字段路径 | 观测 | 类型/样本 | 蓝海用途（主角色） | 全部角色 | 置信 | 依据/说明 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const f of fs) {
    const path = `${f.fieldPath}${f.positionLabel ? `（位置${f.positionIndex}：${f.positionLabel}）` : ''}`;
    const why = [fieldEvidenceText(f), f.note].filter(Boolean).join('；');
    L.push(
      `| \`${esc(path)}\` | ${f.observed ? `${f.valueCount}` : '仅文档'} | ${esc(sampleText(f))} | ${esc(f.primaryRoleLabel)} | ${esc(f.roles.join(' / '))} | ${f.confidence} | ${esc(trunc(why, 180))} |`,
    );
  }
  return L;
}

export function renderCoverageMarkdown(matrix, {jsonRel, jsonSha256, command}) {
  const s = matrix.summary;
  const eps = matrix.endpoints;
  const fields = matrix.fields;
  const active = eps
    .filter((e) => e.scope === 'in_scope' && e.support !== 'none')
    .sort(
      (a, b) =>
        SUPPORT_ORDER[a.support] - SUPPORT_ORDER[b.support] ||
        b.latestCalls - a.latestCalls ||
        a.key.localeCompare(b.key),
    );
  const inScope = eps.filter((e) => e.scope === 'in_scope');
  const unintegrated = inScope.filter((e) => e.support === 'none');
  const otherScope = eps.filter((e) => !['in_scope'].includes(e.scope));
  const L = [];
  L.push('# 蓝海选品字段覆盖矩阵（MCP + CLI 离线盘点）', '');
  L.push(
    `> 由 \`${command}\` 生成，**别手改**；数字随本机离线留痕、代码与工具清单变化。生成时间：${matrix.generatedAt}。`,
  );
  L.push(`> 全量 JSON：\`${jsonRel}\`（sha256 \`${jsonSha256}\`，字段明细/证据行号/未接入端点字段都在里面）。`);
  L.push('> 全程只读本地文件，**0 次 Sorftime 接口调用、0 积分**。', '');

  L.push('## 一、先看结论', '');
  L.push(
    `- **没有“所有字段都用于选品”**：US 蓝海在范围端点 **${s.endpoints.inScopeTotal}** 个，其中最近一轮/历史轮/代码条件可达的活跃端点 **${s.endpoints.inScopeActive}** 个、未接入 **${s.endpoints.inScopeUnintegrated}** 个；有本机回包样本的端点 **${s.endpoints.inScopeObserved}** 个。`,
  );
  L.push(
    `- **活跃端点的已观测/已声明字段 ${s.fields.activeTotal} 个**：真正直接进入硬门/排序/算账/专利的字段 **${s.fields.decisionImpact}** 个（${pct(s.fields.decisionImpact, s.fields.activeTotal)}）；其余 **${s.fields.noDirectDecision}** 个是仅报告/需求参考/已映射未证实/未消费/未确认。`,
  );
  const nonDecisionText = ROLE_ORDER.filter((r) => !DECISION_ROLES.has(r))
    .map((r) => `${ROLE_LABELS[r]} **${s.fields.byRoleActive[r] ?? 0}**`)
    .join('、');
  L.push(`- 拆开看（各项相加等于上行“其余” ${s.fields.noDirectDecision} 个）：${nonDecisionText}。`);
  L.push(
    `- **未接入蓝海的 US/1688 端点 ${s.endpoints.inScopeUnintegrated} 个**，它们已从本地文档展开 **${s.fields.unintegratedFields}** 个声明字段（全在 JSON；Markdown 只列端点摘要）。另有 **${s.endpoints.inScopeNoFields}** 个在范围端点未展开出字段（不等于 0 个字段）：**${s.endpoints.inScopeNoFieldsWithDoc}** 个有本地文档章节（字段表在引用类型文档或仅声明根容器），**${s.endpoints.inScopeNoFieldsNoDoc}** 个本地未解析到文档章节（或无离线 schema）。`,
  );
  L.push(
    `- 字典直接用途与源码核对不一致的字段 **${s.fields.dictionaryUnderreported}** 个（例如 keyword_detail.sales_volume_90d 实际经派生进入广告账），已在本矩阵补标，见补维建议。`,
  );
  L.push(
    `- 最近一轮：\`${s.inputs.latestRunId ?? '未识别'}\`（\`${s.inputs.latestOutDir ?? '—'}\`，生成于 ${s.inputs.latestGeneratedAt ?? '—'}），调用台账 ${s.inputs.latestLedgerRows} 行；历史 US 蓝海轮 ${s.inputs.historicalUsRuns} 个 / 台账 ${s.inputs.historicalLedgerRows} 行。`,
    '',
  );

  L.push('## 二、口径与判定方法', '');
  L.push(
    '- **来源**：`demo_raw/**/*.jsonl`（MCP 与 `cli:` 真实留痕，rawRef 大回包已在内存展开）、`series/**/data/raw/**` 快照、离线工具快照与本地 CLI API 文档（只读）。',
  );
  L.push(
    '- **CLI 本地文档**：按“平台×端点”分别解析与挂载（键为 `平台:端点`），仅同平台内合并；同名端点（如 Amazon/1688/Shopee 的 `ProductRequest`）不跨平台共用字段说明或积分标注。',
  );
  L.push(
    '- **CLI 调用归属（support）**：台账按平台×端点归属（原生行 domain 与守卫行 runId 配对去重）；无 runId 可归属或同名缺 domain 定不了平台的调用不计入具体平台，不摊到各平台。',
  );
  L.push(
    '- **字段**：对象/对象数组展开到叶子；无表头元组数组保留 `colN` 位置名（已核列义写标签，其余标“未标注”），不编列名；`doc` 仅作字段说明，不单独计为业务字段。',
  );
  L.push(
    '- **用途优先级**：① 数据字典 `usedIn`（只算直接用途）→ ② 人工核对源码的消费规则（生成时校验源码证据存在）→ ③ 端点范围内的静态字段名回退。静态回退只证明“同端点范围内出现字段名”，不冒充完整数据流；通用字段名（如 title/score）不靠同名硬判，标“未确认”。',
  );
  L.push(
    '- **“参与判断”** = 至少命中硬门/淘汰资格、排序/参考分、算账/货源/广告成本、专利 IP 四类之一；**仅报告/需求参考不算参与判断**。字段数占比只是盘点口径，不代表字段价值、调用成本或盈利贡献。',
  );
  L.push(
    '- **未观测端点**：MCP 无离线字段 schema 的端点不会凭空生成字段；CLI 按本地文档展开的字段标 `仅文档`（valueCount=0），不冒充真实回包观测。',
    '',
  );

  L.push('## 三、端点总览', '');
  L.push('| 范围 | 端点数 | 说明 |', '| --- | ---: | --- |');
  L.push(
    `| US 蓝海在范围（活跃） | ${s.endpoints.inScopeActive} | 最近一轮 ${s.endpoints.activeBySupport.latest ?? 0}｜历史轮 ${s.endpoints.activeBySupport.historical ?? 0}｜代码条件可达 ${s.endpoints.activeBySupport.conditional ?? 0} |`,
  );
  L.push(`| US 蓝海在范围（未接入） | ${s.endpoints.inScopeUnintegrated} | 本机台账/蓝海显式调用点均未见 |`);
  L.push(`| 蓝海其它站点（GB/DE） | ${s.endpoints.otherSiteTotal} | 本次矩阵聚焦 US，仅在 JSON 留档 |`);
  L.push(
    `| 其它平台（Shopee/Walmart/Temu/TikTok/社交等） | ${s.endpoints.outOfScopeTotal} | 不属 US 蓝海选品范围，仅在 JSON 留档 |`,
  );
  L.push(`| 运维/写操作/额度 | ${s.endpoints.operationalTotal} | 不计选品业务维度 |`);
  L.push(`| 跨站/指令模板 | ${s.endpoints.crossPlatformTotal} | 不直接产出蓝海数字 |`);
  L.push(
    `| **合计** | **${s.endpoints.total}** | MCP ${s.endpoints.mcpTotal}｜CLI ${s.endpoints.cliTotal}；有任意回包样本 ${s.endpoints.observedAny}；有字段 ${s.endpoints.withFieldsAny} |`,
    '',
  );

  L.push('### 活跃端点的主角色分布（字段数，可多角色但主角色唯一）', '');
  L.push('| 主角色 | 字段数 | 占活跃字段 |', '| --- | ---: | ---: |');
  for (const r of ROLE_ORDER) {
    const n = s.fields.byRoleActive[r] ?? 0;
    if (n) L.push(`| ${ROLE_LABELS[r]} | ${n} | ${pct(n, s.fields.activeTotal)} |`);
  }
  L.push(`| **合计** | **${s.fields.activeTotal}** | 100% |`, '');
  L.push(
    `> 标签可重叠：硬门 ${s.fields.tagCounts.gate}、排序/参考 ${s.fields.tagCounts.rank}、算账/货源/广告 ${s.fields.tagCounts.accounting}、专利IP ${s.fields.tagCounts.patent}、需求/参考 ${s.fields.tagCounts.demand}、报告 ${s.fields.tagCounts.report}。`,
    '',
  );

  L.push('## 四、蓝海当前在调用的端点（活跃）', '');
  L.push(...endpointTableLines(active, fields));
  if (s.endpoints.inScopeActiveNoFields.length) {
    L.push(
      '',
      `**活跃但本机无有效回包、字段未展开的端点（${s.endpoints.inScopeActiveNoFields.length}）**：${s.endpoints.inScopeActiveNoFields.map((x) => `\`${x}\``).join('、')}。`,
      '',
    );
  } else L.push('');

  L.push('## 五、US/1688 在范围但未接入蓝海的端点', '');
  L.push(
    '| 端点 | 通道 | 平台 | 观测样本 | 字段(观测/仅文档) | 文档单次积分 | 备注 |',
    '| --- | --- | --- | ---: | ---: | ---: | --- |',
  );
  for (const e of unintegrated.filter((x) => x.fieldCount > 0).sort((a, b) => b.fieldCount - a.fieldCount)) {
    L.push(
      `| ${esc(e.displayName)} | ${e.channel.toUpperCase()} | ${esc(e.platform)} | ${e.observedSamples} | ${e.fieldCount} (${e.observedFieldCount}/${e.docOnlyFieldCount}) | ${e.creditsDocumented ?? '—'} | ${esc(trunc(e.note || e.scopeReason, 90))} |`,
    );
  }
  L.push('');
  const zeroUnWithDoc = unintegrated.filter((x) => x.fieldCount === 0 && hasDocInfo(x)).map((x) => x.displayName);
  const zeroUnNoDoc = unintegrated.filter((x) => x.fieldCount === 0 && !hasDocInfo(x)).map((x) => x.displayName);
  for (const [label, names] of [
    ['未接入、有本地文档章节但未展开出字段的端点', zeroUnWithDoc],
    ['未接入、本地未解析到文档章节且字段未展开的端点', zeroUnNoDoc],
  ]) {
    if (names.length) L.push(`**${label}（${names.length}）**：${names.map((x) => `\`${x}\``).join('、')}。`, '');
  }

  L.push('## 六、活跃端点里“未消费 / 仅映射 / 未确认”的重点字段', '');
  const openRoles = new Set(['unconsumed', 'parsed_or_stored', 'unconfirmed']);
  const openByEp = active
    .map((e) => ({e, open: fields.filter((f) => f.endpointKey === e.key && openRoles.has(f.primaryRole))}))
    .filter((x) => x.open.length)
    .sort((a, b) => b.open.length - a.open.length);
  if (!openByEp.length) L.push('（无）', '');
  else {
    L.push('| 端点 | 未消费 | 已映射未证实 | 未确认 | 代表字段（最多 12 个） |', '| --- | ---: | ---: | ---: | --- |');
    for (const {e, open} of openByEp.slice(0, 30)) {
      const c = (r) => open.filter((f) => f.primaryRole === r).length;
      L.push(
        `| ${esc(e.displayName)} | ${c('unconsumed')} | ${c('parsed_or_stored')} | ${c('unconfirmed')} | ${esc(
          open
            .slice(0, 12)
            .map((f) => f.leaf)
            .join('、'),
        )}${open.length > 12 ? ' 等' : ''} |`,
      );
    }
    L.push('', `> 只列前 30 个端点；完整逐字段角色/证据/样本见 JSON 与下方活跃端点明细。`, '');
  }

  L.push('## 七、补维建议（只给决定依据，不改任何判据）', '');
  L.push('| 优先级 | 维度/事项 | 证据 | 为什么 | 建议动作 | 护栏 |', '| --- | --- | --- | --- | --- | --- |');
  for (const r of matrix.recommendations ?? []) {
    L.push(
      `| ${esc(r.priority)} | ${esc(r.title)} | ${esc(trunc(r.evidence, 160))} | ${esc(trunc(r.why, 140))} | ${esc(trunc(r.action, 140))} | ${esc(trunc(r.guard, 100))} |`,
    );
  }
  L.push(
    '',
    '> 建议只是离线判断；**本轮不新增接口调用、不改硬门/排序/报告逻辑**。要补哪一项，先单独定口径、成本上限和是否只进报告。',
    '',
  );

  L.push('## 八、活跃端点字段明细（US 蓝海）', '');
  for (const e of active) {
    const fs = fields.filter((f) => f.endpointKey === e.key);
    L.push(`### ${e.displayName}（${e.platform} / ${e.supportLabel}）`, '');
    if (!fs.length) {
      L.push(`- ${e.note || '无字段可展开'}`, '');
      continue;
    }
    if (e.note) L.push(`- 备注：${e.note}`);
    L.push(
      `- 样本 ${e.observedSamples}（demo_raw ${e.rawSamples} / series ${e.seriesSamples} / 兜底 ${e.fallbackSamples}；空回包 ${e.emptySamples}；非 US 跳过 ${e.nonUsSamples}）；协议/额度字段：${e.envelopeKeys.map((x) => `\`${x}\``).join('、') || '无'}${e.creditsDocumented !== null ? `；CLI 文档单次积分 ${e.creditsDocumented}` : ''}`,
      '',
    );
    L.push(...fieldTableLines(fs), '');
  }

  L.push('## 九、其它范围端点摘要', '');
  L.push('| 范围 | 端点数 | 有样本 | 有字段 | 代表端点 |', '| --- | ---: | ---: | ---: | --- |');
  for (const scope of ['other_blueocean_site', 'out_of_scope', 'operational', 'cross_platform']) {
    const xs = otherScope.filter((e) => e.scope === scope);
    if (!xs.length) continue;
    L.push(
      `| ${scope} | ${xs.length} | ${xs.filter((e) => e.observedSamples > 0).length} | ${xs.filter((e) => e.fieldCount > 0).length} | ${esc(
        xs
          .slice(0, 8)
          .map((e) => e.displayName)
          .join('、'),
      )}${xs.length > 8 ? ' 等' : ''} |`,
    );
  }
  L.push('', '> 其它范围的字段/证据在 JSON 全量里保留；它们不参与 US 蓝海字段覆盖率分母。', '');

  L.push('## 十、限制与复跑', '');
  for (const c of matrix.inputs.caveats) L.push(`- ${c}`);
  if (s.warnings?.length) for (const w of s.warnings) L.push(`- 警告：${w}`);
  L.push(`- 复跑：\`${command}\``);
  L.push('- 本矩阵是离线字段盘点工具，不是选品报告，也不构成盈利或法律结论。', '');
  return L.join('\n');
}
