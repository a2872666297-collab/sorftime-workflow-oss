// stage34-flow.mjs — market 视角 structure（阶段 3 类目竞争结构）取数编排
// 实时走 guardedCall（内部在 fetchCategoryProducts），不读本地响应缓存，逐笔留痕并做余额差单价探测。
import {getAdapter} from '../../platforms/index.mjs';
import {callCapability} from '../../platforms/core/protocol.mjs';
import {analyzeCategoryCompetition} from '../../analyzers/competition-structure.mjs';
import {intArg} from '../shared.mjs';
import {flagOn, readCreditBalance, probeUnitCall, summarizeProbes, loadFromRun} from './stage34-probe.mjs';
import {guardedCall} from '../../platforms/core/budget.mjs';

/** 阶段 3：类目竞争结构（market structure） */
export async function competitionStructureReport(ctx, a = {}, deps = {}) {
  if ((ctx.platform ?? 'amazon') !== 'amazon') throw new Error('视角 structure 只支持 Amazon（--platform=amazon）');
  const site = String(a.site ?? ctx.site ?? 'US');
  const asOf = ctx.asOf ?? new Date();
  const limit = Math.max(1, intArg(a.limit, 5));
  const probe = flagOn(a.probe, true);
  const runInfo = loadFromRun(a['from-run']);
  const log = ctx.log ?? (() => {});
  const probes = [];
  const getBalance = () => readCreditBalance(deps.guardedCall ?? guardedCall);
  const fetchCategory =
    deps.fetchCategoryProducts ??
    (async (nid, o) =>
      callCapability(deps.adapter ?? (await getAdapter('amazon')), 'market.categoryTopProducts', nid, o));

  const nodeMap = new Map();
  const ensureNode = (nodeId, name = null) => {
    const key = String(nodeId ?? '').trim();
    if (!key) return null;
    if (!nodeMap.has(key)) nodeMap.set(key, {nodeId: key, categoryName: name, candidates: []});
    else if (name && !nodeMap.get(key).categoryName) nodeMap.get(key).categoryName = name;
    return nodeMap.get(key);
  };
  const pickByNode = new Map();
  for (const p of runInfo?.picks ?? []) {
    if (p?.marketNodeId !== undefined && p?.marketNodeId !== null && String(p.marketNodeId).trim()) {
      const nk = String(p.marketNodeId).trim();
      if (!pickByNode.has(nk)) pickByNode.set(nk, p.market ?? null);
      ensureNode(nk, p.market ?? null).candidates.push({
        asin: p.asin,
        sales: p.sales ?? null,
        price: p.price ?? null,
        salesOverHot:
          Boolean(p.salesOverHot) ||
          (Array.isArray(p.softWarnings) && p.softWarnings.some((w) => String(w).includes('3000'))),
      });
    }
  }
  // 显式 --node 放最前面，再补 --from-run 的候选类目；同 nodeId 去重
  const ordered = [];
  const seenOrdered = new Set();
  const pushOrdered = (nid) => {
    const k = String(nid ?? '').trim();
    if (!k || seenOrdered.has(k)) return;
    seenOrdered.add(k);
    ordered.push(k);
  };
  for (const s of String(a.node ?? '').split(/[,，]/)) pushOrdered(s);
  for (const k of nodeMap.keys()) pushOrdered(k);

  const chosen = ordered.slice(0, limit);
  if (!chosen.length) {
    throw new Error(
      '视角 structure 需要 --node=<nodeId,逗号分隔> 或 --from-run=<blueocean目录或json>（本次未发起任何接口调用）',
    );
  }
  const notes = [
    '阶段 3 小样本实测：category_products（类目 BestSeller Top100）按候选/指定类目实时取数；同一 nodeId 只取一次。',
    '所有份额分母为本次 Top100 样本（或注明字段已知的子集），不是整类目口径；参考信号均为自定线，不进硬门、不改候选去留。',
  ];
  if (ordered.length > limit)
    notes.push(
      `请求/候选涉及 ${ordered.length} 个不同类目，受 --limit=${limit} 限制只取了前 ${limit} 个（未静默丢弃，已在报告注明）。`,
    );

  const nodes = [];
  for (const nid of chosen) {
    const meta = nodeMap.get(nid) ?? {nodeId: nid, categoryName: pickByNode.get(nid) ?? null, candidates: []};
    try {
      const {res, probeRow} = await probeUnitCall(
        'category_products',
        'category_products',
        () => fetchCategory(nid, {site}),
        {probe, getBalance, log},
      );
      probes.push(probeRow);
      const analysis = analyzeCategoryCompetition(res?.products ?? [], {
        nodeId: nid,
        categoryName: meta.categoryName,
        site,
        asOf,
        candidates: meta.candidates,
      });
      nodes.push({
        ...analysis,
        unitCreditsDelta: probeRow.creditsDelta,
        source: res?.provenance ?? {tool: 'category_products'},
      });
    } catch (err) {
      if (err?.probeRow) probes.push(err.probeRow);
      const msg = String(err?.message ?? err).slice(0, 180);
      nodes.push({
        ok: false,
        dataState: 'unavailable',
        dataStateLabel: '接口失败/数据不可得',
        nodeId: nid,
        categoryName: meta.categoryName,
        reason: msg,
        sampleSize: 0,
      });
      ctx.errors?.push({step: `category_products(${nid})`, error: msg});
    }
  }
  return {
    view: 'structure',
    platform: 'amazon',
    site,
    term: chosen.join(','),
    fromRun: runInfo ? {file: runInfo.file, generatedAt: runInfo.generatedAt} : null,
    limit,
    probed: probe,
    nodes,
    probes,
    unitPriceSummary: summarizeProbes(probes),
    notes,
  };
}
