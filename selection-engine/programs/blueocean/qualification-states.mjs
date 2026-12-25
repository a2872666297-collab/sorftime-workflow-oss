// qualification-states.mjs — 候选三状态（2026-12-23 阶段 1，用户确认）
//
// 把"最终合格"拆成三个互不替代的状态，防止"过了筛选"被误读成"可以上架/可以采购"：
//   · 需求状态：月销硬门 ≥100（<100 淘汰；100–299 有效需求；≥300 优先参考档）。
//   · 商业状态：商业预算 + 算账（商业预算通过 = 通过；账没算全 = 待核实；明确不过 = 淘汰）。
//   · 上架状态：专利/视觉/商标版权风险未解决 = 待核实，**不得标上架合格**。
// 只有三项全部为 pass 才标"可执行"；其余只写"还缺什么"。

export const QUAL_STATE_LABELS = Object.freeze({pass: '通过', fail: '淘汰', pending: '待核实'});
// 需求门槛默认线（自定线；调用方可传入实际生效的 policy.salesMin 覆盖）
export const DEMAND_MIN = 100;
export const DEMAND_PRIORITY = 300;

const norm = (s) => (s === 'passed' ? 'pass' : s === 'failed' || s === 'rejected' ? 'fail' : s);

export function pickQualification(p = {}, {salesMin = DEMAND_MIN} = {}) {
  // —— 需求 ——（门槛线用本轮实际生效的 policy.salesMin，不再写死 100；优先档 300 是固定命名档）
  const floor = Number.isFinite(Number(salesMin)) && Number(salesMin) > 0 ? Number(salesMin) : DEMAND_MIN;
  const sales = p.sales === null || p.sales === undefined || p.sales === '' ? null : Number(p.sales);
  let demand;
  let demandWhy;
  if (sales === null || !Number.isFinite(sales)) {
    demand = 'pending';
    demandWhy = '月销缺，待核实';
  } else if (sales < floor) {
    demand = 'fail';
    demandWhy = `月销 ${sales} < ${floor}（最低观察线）`;
  } else if (sales >= DEMAND_PRIORITY) {
    demand = 'pass';
    demandWhy = `月销 ${sales} ≥ ${DEMAND_PRIORITY}（优先参考档）`;
  } else {
    demand = 'pass';
    demandWhy = `月销 ${sales}（${floor}–${DEMAND_PRIORITY - 1} 有效需求）`;
  }
  // —— 商业 ——
  const cb = p.commercialBudget ?? null;
  const cbState = cb ? norm(cb.pass === true || cb.status === 'pass' ? 'pass' : cb.status) : null;
  let business;
  let businessWhy;
  if (p.commercialStatus === 'pass' || cbState === 'pass') {
    business = 'pass';
    businessWhy = '商业预算通过';
  } else if (p.commercialStatus === 'fail' || cbState === 'fail') {
    business = 'fail';
    businessWhy = '商业预算不过';
  } else {
    business = 'pending';
    businessWhy = cb && cb.status ? `商业预算 ${cb.status}（待核实）` : '账/商业预算未算全（待核实）';
  }
  // —— 上架 ——
  let listing = 'pass';
  let listingWhy = '未见未解决的上架阻断项（不含法律意见）';
  const blocking = Number(p.patentImage?.blocking ?? 0);
  const evidence = p.evidenceStatus ?? null;
  const visionFailed = Boolean(p.patentImage?.visionFailed) || Number(p.patentImage?.visionFailures?.length ?? 0) > 0;
  const hasEvidenceState = evidence !== null && evidence !== undefined && evidence !== '';
  const patentChecked =
    p.patentImage !== null && p.patentImage !== undefined ? true : p.patentHits !== null && p.patentHits !== undefined;
  if (blocking > 0) {
    listing = 'pending';
    listingWhy = `外观在权命中 ${blocking} 件未核实（不得标上架合格）`;
  } else if (visionFailed) {
    listing = 'pending';
    listingWhy = '视觉复核调用失败/未完成（待核实，不得标上架合格）';
  } else if (p.ipManual?.cleared !== true) {
    listing = 'pending';
    listingWhy = `商标/版权未人工核（缺 ${(p.ipManual?.missing ?? []).join('、') || '人工确认'}）`;
  } else if (!hasEvidenceState || !patentChecked) {
    listing = 'pending';
    listingWhy = '专利/视觉或证据状态缺失（未查不等于通过，待核实）';
  } else if (evidence !== 'complete' && evidence !== 'ok') {
    listing = 'pending';
    listingWhy = `证据不完整（${evidence}），待核实`;
  } else if (p.patentRisk && Number(p.patentRisk.hits) > 0 && !p.patentRisk.verified) {
    listing = 'pending';
    listingWhy = '专利命中未核实，待核实';
  }
  const executable = demand === 'pass' && business === 'pass' && listing === 'pass';
  return {
    demand: {state: demand, label: QUAL_STATE_LABELS[demand], why: demandWhy},
    business: {state: business, label: QUAL_STATE_LABELS[business], why: businessWhy},
    listing: {state: listing, label: QUAL_STATE_LABELS[listing], why: listingWhy},
    executable,
  };
}

/** 给 picks / candidateData 逐条挂上 qualification（原位写入） */
export function attachQualificationStates(list = [], opts = {}) {
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || typeof p !== 'object') continue;
    // 字段名避开旧字段 qualification（旧口径的评级对象），用 qualificationStates
    p.qualificationStates = pickQualification(p, opts);
  }
  return list;
}

/** 报告里的一张小表：需求/商业/上架 三状态 + 是否可执行 */
export function qualificationLines(picks = [], opts = {}) {
  const list = Array.isArray(picks) ? picks : [];
  if (!list.length) return [];
  const L = [
    '',
    '**候选三状态（需求 / 商业 / 上架，互不替代；只有三项全通过才进“可执行”）**：',
    '',
    '| ASIN | 需求 | 商业 | 上架 | 可执行 | 还缺什么 |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const p of list) {
    const q = p.qualificationStates ?? pickQualification(p, opts);
    const d = q.demand,
      b = q.business,
      l = q.listing;
    const gaps = [d, b, l]
      .filter((x) => x.state !== 'pass')
      .map((x) => x.why)
      .join('；');
    L.push(`| ${p.asin} | ${d.label} | ${b.label} | ${l.label} | ${q.executable ? '是' : '否'} | ${gaps || '—'} |`);
  }
  L.push(
    '',
    '> 「可执行」= 需求/商业/上架三项全通过；未解决实质专利风险、视觉复核失败、商标版权未人工核 → 上架待核实，不得标上架合格（非法律意见）。',
    '',
  );
  return L;
}
