// select/admission.mjs — 准入四问（2026-12-02）
//
// 职责：选品的品级判据（售价/月销/评论/评分…）回答的是"这个品有没有机会"，
// 但回答不了"我们这种中小卖家能不能做"。一个 $129 的带电品牌货，毛利算得再漂亮，
// 卡在钱、证、牌上是根本做不了的。这一层放在"深挖算账之后、下结论之前"。
//
// 四问（任一不过 = 不做，不给"待核"以外的模糊结论）：
//   ① 钱：首批资金 ≤ 首单上限（默认 $500）
//   ② 证：带电/儿童/食品接触/化妆品，没确认证书 → 不做（不是"待核"）
//   ③ 牌：像品牌货但没授权 → 不做
//   ④ 货：货源数据不可信（货款占售价 <2.5% 或 1688 标题像配件）→ 成本不算数
import {num} from '../../platforms/core/schema.mjs';
import {isKnownBrand} from '../../knowledge/known-brands.mjs';

/** 每条规矩的依据：哪来的、能不能改、出处在哪（2026-12-02 联网核实） */
export const BASIS = Object.freeze({
  capital: {
    kind: '项目自定线',
    what: '首批资金 ≤ $500',
    why: '这是我们给中小卖家定的风险上限，不是平台规则、也不是行业标准；可 --capital-cap 改',
    industry:
      '行业常见做法是"首批 = 60 天预估销量 + 10% 缓冲"，起步常在 200 件以内，并把 PPC 算进启动预算——按这个口径，很多品首批要几千美金，不是 500',
    sources: [
      {what: '首批量按 60 天销量 + 10% 缓冲（第三方卖家实操）'},
      {what: '卖家论坛建议起步 200 件以内、PPC 算启动预算'},
    ],
  },
  cert: {
    kind: '平台政策（有官方来源）',
    what: '带电/儿童/食品接触/化妆品/补充剂：没有证书不能上',
    why: '儿童产品要 CPC + 第三方实验室报告（CPSIA、ASTM F963、16 CFR 1610/1611，铅<90ppm、邻苯<0.1%）；化妆品/器械/食品/补充剂走 FDA；2026-07-08 起证书数据还要在入关时电子申报',
    industry: '认证是门票，不是加分项；做不了证书的类目，毛利再高也不该进',
    sources: [
      {what: '儿童产品 CPC / CPSIA / ASTM 要求（2026 版整理）'},
      {what: 'FDA/CPC/GCC 分类与 2026-07-08 电子申报变化'},
      {what: '受限类目与测试要求（CPSC/CPSIA 口径）'},
    ],
  },
  brand: {
    kind: '平台政策（有官方来源）',
    what: '代理品牌没授权 → 不做',
    why: '亚马逊品牌/类目审核要求：授权书 + 180 天内发票（部分类目 90–180 天），发票要显示品牌、数量、双方信息；形式发票（pro-forma）不接受',
    industry: '不是自己品牌的货，没有授权就是侵权风险；自有品牌（白牌）不受这条限制',
    sources: [
      {what: '品牌审核发票要求：180 天内、非形式发票（卖家论坛官方答复）'},
      {what: '品牌授权书（LOA）与发票日期 90–180 天要求'},
    ],
  },
  supply: {
    kind: '行业口径推导（自己定的阈值）',
    what: '货款占售价 <5% → 货源不可信，成本不算数',
    why: '行业成本结构：COGS（工厂+运费+关税）通常占零售价 25–40%，FBA 费用占 25–35%。货款单独一项若不到零售价 5%，基本只可能是匹配错了品',
    industry:
      '这条不是平台规则，是"数字可信度"门槛：阈值 5% 由行业 25–40% 反推并留足余量；原来拍的是 2.5%，样本只有 11 个',
    sources: [{what: 'FBA 成本结构：COGS 25–40%、FBA 费用 25–35%（2026）'}],
  },
});

export const ADMISSION = Object.freeze({
  capitalCapUsd: 500,
  certCategories:
    /(charger|battery|lithium|power bank|toy|kids|children|baby|cosmetic|skin|serum|cream|food|contact|supplement|vitamin|medical|thermometer|mask|sanitizer|chemical|pesticide|electronic|bluetooth|usb|led|lamp|heater|fan|steamer|iron)/i,
  // 行业 COGS 占零售 25–40%（货款+运费+关税），货款单项 <5% 基本不可能；原 2.5% 是 11 个样本拍的，已按行业口径上调
  supplyFloorPct: 5,
  partsWords: /(适用于|配件|滤芯|替换|纸尿裤|尿不湿|垫|贴纸|耗材)/,
});

/**
 * 准入判定。
 * @param {{price?:number, capitalUsd?:number|null, brand?:string|null, brandAuthorized?:boolean|null, category?:string, title?:string, costUsd?:number|null, supplierTitle?:string|null, certConfirmed?:boolean|null}} p
 * @returns {{ok:boolean, fails:{code:string,label:string,why:string}[], unknowns:string[]}}
 */
export function admissionOf(p = {}, opts = {}) {
  // null 是"没给"，不是 $0（Number(null) === 0）：没给就用默认线
  const capGiven =
    opts.capitalCapUsd === null || opts.capitalCapUsd === undefined || opts.capitalCapUsd === ''
      ? NaN
      : Number(opts.capitalCapUsd);
  const capitalCapUsd = Number.isFinite(capGiven) ? capGiven : ADMISSION.capitalCapUsd;
  // 未显式指定预算上限时（enforceCapital === false），不替卖家瞎假设他只有 $500 预算把好品判死刑，
  // 而是把算出来的首批资金原样标进提示，让卖家按自己口袋决定。
  const enforceCapital = opts.enforceCapital !== false;
  // 卖家自有品牌（或已拿授权）：品牌不挡路；有工厂：认证只是待办，不是障碍
  const brandOwned = opts.ownBrand === true || opts.brandAuthorized === true;
  const fails = [];
  const unknowns = [];
  const price = num(p.price);

  // ① 钱
  const capital = num(p.capitalUsd);
  const budgetSoft = opts.budgetSoft === true;
  if (capital === null) unknowns.push('首批资金没算（缺货款/数量/广告预算）');
  else if (enforceCapital && capital > capitalCapUsd) {
    // 首单预算档开了软模式（2026-12-08）：超档不判死，标成"可分批/降起订量"的未核项
    if (budgetSoft) unknowns.push(`首批 $${capital.toFixed(0)} 超预算档 $${capitalCapUsd}：可分批/降起订量再试`);
    else
      fails.push({
        code: 'capital',
        label: '钱不够',
        why: `首批要 $${capital.toFixed(0)}，超过首单上限 $${capitalCapUsd}`,
      });
  } else if (!enforceCapital && capital > capitalCapUsd) {
    unknowns.push(`首批约需 $${capital.toFixed(0)}（本轮未指定预算上限，请按自身资金确认）`);
  }

  // ② 证（三态）：明确没有证书 → 不做；需要证书但还没核 → 未核
  const hay = `${p.category ?? ''} ${p.title ?? ''}`;
  const needsCert = ADMISSION.certCategories.test(hay);
  if (needsCert && p.certConfirmed === false) {
    fails.push({code: 'cert', label: '认证没确认', why: '带电/儿童/食品接触/化妆品类：没有证书不能上'});
  } else if (needsCert && p.certConfirmed !== true) {
    unknowns.push('类目要强制认证，证书还没核');
  }

  // ③ 牌
  const brand = typeof p.brand === 'string' ? p.brand.trim() : '';
  if (brandOwned) {
    // 卖的就是自己的牌子/有授权，不算障碍
  } else if (brand && p.brandAuthorized === false) {
    fails.push({code: 'brand', label: '品牌没授权', why: `这是品牌货（${brand}）且没有授权：卖不了`});
  } else if (brand && p.brandAuthorized !== true) {
    unknowns.push(`品牌"（${brand}）是自有还是代理，没核`);
  }

  // ④ 货
  const cost = num(p.costUsd);
  const supplierTitle = String(p.supplierTitle ?? '');
  if (price && cost !== null) {
    const share = (cost / price) * 100;
    if (share < ADMISSION.supplyFloorPct) {
      unknowns.push(`货源不可信：货款只占售价 ${share.toFixed(1)}%（行业 COGS 25–40%），要人工核同款`);
    } else if (
      supplierTitle &&
      ADMISSION.partsWords.test(supplierTitle) &&
      !ADMISSION.partsWords.test(String(p.title ?? ''))
    ) {
      unknowns.push(`货源不可信：1688 标题像配件/耗材（${supplierTitle.slice(0, 16)}…），要人工核同款`);
    }
  } else {
    unknowns.push('货源成本没取到');
  }

  return {ok: fails.length === 0, fails, unknowns};
}

/** 一句话结论：给报告用，不编 */
export function admissionLine(result) {
  if (!result) return '准入：没判';
  if (!result.ok) return `准入：不做（${result.fails.map((f) => f.label).join('、')}）`;
  if (result.unknowns.length) return `准入：过了已完成项，仍有未核（${result.unknowns.join('；')}）`;
  return '准入：四问都过（钱=项目自定线；证/牌=平台政策；货=行业口径推导）';
}

/**
 * 把准入四问挂到候选行上；过不了的直接把 verdict 改成"不做"。
 * 货源相关的"未核"不动 verdict，只记录（避免拿错配价当成本却又不给结论）。
 * @param {object[]} candidates
 * @returns {{blocked:number, unknown:number}}
 */
export function applyAdmission(candidates = [], opts = {}) {
  let blocked = 0;
  let unknown = 0;
  for (const c of candidates) {
    if (!c) continue;
    const capital = c?.capital?.cashRequiredUsd ?? null;
    const supplyDoubt =
      c?.supplyMatch?.same === false
        ? '1688 报价判为不同款，成本不可用'
        : c?.costBasis === 'similar-estimate'
          ? '成本按相似品估算，同款未验证'
          : null;
    const r = admissionOf(
      {
        // 首单上限跟着本次跑的参数走（各平台/各模式下不一样）
        ...{},
        ...{},
        price: c?.priceUsd ?? c?.price ?? null,
        capitalUsd: capital,
        brand: c?.brand ?? null,
        // 行级授权状态要传进去：只传 opts 的话，c.brandAuthorized=false 这种"明确没授权"会被当成"未核"
        brandAuthorized: c?.brandAuthorized ?? null,
        category: [c?.category, c?.subCategory].filter(Boolean).join(' '),
        title: c?.title ?? '',
        costUsd: null,
        supplierTitle: null,
      },
      {
        capitalCapUsd: opts.capitalCapUsd,
        enforceCapital: opts.enforceCapital,
        budgetSoft: opts.budgetSoft === true,
        ownBrand: opts.ownBrand,
        brandAuthorized: opts.brandAuthorized,
      },
    );
    if (supplyDoubt) r.unknowns.push(supplyDoubt);
    c.admission = {...r, line: admissionLine(r)};
    if (!r.ok) {
      blocked += 1;
      if (c.decision) {
        c.decision.admissionBlocked = true;
        c.decision.admissionReasons = r.fails.map((f) => f.label);
        if (c.decision.verdict !== '不做') {
          c.decision.verdictBeforeAdmission = c.decision.verdict;
          c.decision.verdict = '不做';
        }
      } else if (c.verdict && c.verdict !== '不做') {
        // 没走深挖的候选（picklist 行）只带 verdict，没有 decision：同样要能改判
        c.verdictBeforeAdmission = c.verdict;
        c.verdict = '不做';
      }
    }
    if (r.unknowns.length) unknown += 1;
    // 已知大牌、又没确认能不能卖 → 不许停在"可做"，降成"待核"（2026-12-02）
    // 只对大牌降级：壳品牌（EDEGG / KAMANINA 这种）是通款，白牌可以复制，不该被拖成待核。
    const brandPresent = typeof c?.brand === 'string' && c.brand.trim() !== '';
    const brandOwned = opts.ownBrand === true || c?.brandAuthorized === true || opts.brandAuthorized === true;
    if (r.ok && brandPresent && !brandOwned && isKnownBrand(c.brand) && c?.verdict === '可做') {
      c.verdictBeforeAdmission = c.verdict;
      c.verdict = '待核';
    }
  }
  return {blocked, unknown};
}
