// entry-path.mjs — 阶段 4：候选级“可行进入路径”（纯函数）
//
// 回答“按这个卖家画像，他准备怎么进去、凭什么可能拿到订单”。它是分析与待核清单，
// 不是新硬门槛，也不会在授权、货源或商标没核实时替卖家假设“可以”。

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function makeRoute(id, label, status, why, requirements, evidenceGaps) {
  return {route: id, label, status, why, requirements, evidenceGaps};
}

export function analyzeEntryPath({profile = {}, candidate = {}} = {}) {
  const caps = profile?.capabilities ?? {};
  const account = candidate?.account ?? {};
  const supplyReady = Boolean(account.sourceFound && account.complete);
  const resaleConfirmed = candidate?.authorization?.resaleConfirmed === true;
  const evidenceGaps = [];
  if (!supplyReady) evidenceGaps.push('缺可核对的货源/报价：先补齐 1688 同款与到岸成本，再谈进入');
  evidenceGaps.push('竞品品牌/主图授权未核实：不能沿用竞品品牌、主图或受版权保护的文案；需核自有品牌名与外观/实用专利');

  const facts = [];
  if (num(candidate?.reviews) !== null) facts.push(`当前链接评论 ${num(candidate.reviews)}`);
  if (num(candidate?.trendYoy) !== null) facts.push(`类目同比 ${num(candidate.trendYoy)}%`);
  if (num(candidate?.sales) !== null) facts.push(`月销信号 ${num(candidate.sales)}`);
  const evidencePhrase = facts.length ? `可验证的切入点：${facts.join('，')}。` : '竞争与需求证据还不完整。';

  const sameListing = makeRoute(
    'same_listing_own',
    '白牌现货 · 同款自建链接',
    supplyReady ? 'possible' : 'pending',
    `不靠改款和品牌，用现货做自己的链接；${evidencePhrase}需要用差异化主图/标题/组合装拿到第一批订单。`,
    ['不沿用竞品品牌', '主图和文案原创或不侵权', '货源与实物规格一致'],
    evidenceGaps,
  );
  const resale = makeRoute(
    'resale',
    '现有商品转售（跟卖/转售）',
    resaleConfirmed ? 'possible' : 'not_ready',
    resaleConfirmed
      ? '已经有可转售的授权记录，可以评估现有链接转售。'
      : '当前没有品牌授权记录；普通卖家不能默认跟卖别人的品牌链接。',
    ['品牌授权或自有品牌证明', '合法货源凭证'],
    resaleConfirmed ? [] : ['缺授权确认：没有授权书/自有品牌证明就不能按转售走'],
  );
  const privateLabel = makeRoute(
    'private_label',
    '贴牌销售（白牌换自有品牌）',
    caps.supplyChain ? 'possible' : 'not_fit',
    caps.supplyChain
      ? '画像有供应链能力，可向供应商确认贴牌、包装和起订量，再回到利润压力测试。'
      : '画像没有供应链能力；贴牌所需的供应商配合、起订与品牌条件未确认。',
    ['供应商接受贴牌', '自有品牌不侵权', '包装后的成本仍通过毛利/广告硬门'],
    caps.supplyChain ? ['贴牌授权与包装成本待供应商确认'] : ['画像未声明供应链能力'],
  );
  const modification = makeRoute(
    'light_modification',
    '轻度改款',
    caps.design ? 'possible' : 'not_fit',
    caps.design
      ? '画像有设计能力；先核评论痛点是否对应一个可改的结构/颜色/配件，并重算改款后的成本。'
      : '画像没有设计/改款能力；现在不把改款当进入方式。',
    ['明确且真实的买家痛点', '改款不侵犯专利', '增量成本后仍满足毛利/广告要求'],
    caps.design ? ['改款效果和增量成本还没有验证'] : ['画像未声明设计/改款能力'],
  );

  const routes = [sameListing, resale, privateLabel, modification];
  let primary = sameListing;
  if (caps.design) primary = modification;
  else if (caps.supplyChain) primary = privateLabel;

  return {
    primary: {...primary, status: primary.status},
    routes,
    summary: `首选进入路径：${primary.label}（${primary.status === 'possible' ? '条件具备，可继续核' : primary.status === 'pending' ? '待核' : '当前画像不适用'}）。${primary.why}`,
  };
}
