// profile-parse.mjs — 卖家自述 → 结构化画像（2026-12-12）
//
// 为什么规则解析而不是直接丢给大模型：
//   · 工作流要离线可跑、可测试，不能每步都依赖外部模型；
//   · 解析错了要能看出来（unknown 列表 + 原文片段），不静默瞎猜。
// 大模型（跑这个工作流的 AI）可以先把卖家的话整理成这段文本，再交给这里。
//
// 原则（和 profile.mjs 一致）：说了就按说的；没说按"没有/最低"；解析不出来的进 unknown。
import {buildProfile, TABOO_RE} from './profile.mjs';

const MONEY_MULT = {万: 10000, w: 10000, W: 10000, 千: 1000, k: 1000, K: 1000};

function toCny(numText, multText) {
  const n = Number(numText);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * (MONEY_MULT[multText] ?? 1));
}

/** 关键词是否被肯定提到（前面 6 个字里有否定词就算否定） */
function mention(text, re) {
  const m = String(text ?? '').match(re);
  if (!m) return undefined;
  const idx = m.index ?? 0;
  const before = String(text).slice(Math.max(0, idx - 6), idx);
  if (/没|无|不|没有|不会|不懂|缺|零/.test(before)) return false;
  return true;
}

const TABOO_RULES = [
  {key: 'food_contact'},
  {key: 'electronics'},
  {key: 'kids'},
  {key: 'liquid'},
  {key: 'powder'},
  {key: 'weapon'},
  {key: 'adult'},
  {key: 'drug'},
  {key: 'pesticide'},
  {key: 'bulky'},
];

/**
 * 解析卖家自述。
 * @param {string} text
 * @returns {{budget:object, capabilities:object, experience?:string, risk?:string, constraints:object, goals:object, taboos:string[], allowedTaboos:string[], identity?:string, role?:string, preferences:object, notes:string[], unknown:string[]}}
 */
export function parseSellerProfile(text) {
  const raw = String(text ?? '');
  const notes = [];
  const budget = parseBudgetSection(raw, notes);
  const capabilities = parseCapabilitiesSection(raw);
  const {experience, risk} = parseExperienceAndRisk(raw);
  const constraints = {};
  const goals = {};
  parseWeightMoqMargin(raw, notes, constraints, goals);
  const {taboos, allowedTaboos} = parseTaboosSection(raw);
  parseVariationLimit(raw, constraints);
  const {identity, role} = parseIdentityAndRole(raw);
  const preferences = {};
  parsePricePreferences(raw, notes, preferences);
  const unknown = collectProfileUnknown({budget, capabilities, experience, risk, constraints, goals});

  return {
    budget,
    capabilities,
    experience,
    risk,
    constraints,
    goals,
    taboos: [...new Set(taboos)],
    allowedTaboos: [...new Set(allowedTaboos)],
    identity,
    role,
    preferences,
    notes,
    unknown,
  };
}

function parseBudgetSection(raw, notes) {
  const budget = {};
  // 预算：优先认"广告预算"，再认"资金/预算/本金/备货/首批"
  const adM = raw.match(/(?:广告|推广)[^\d]{0,8}(\d+(?:\.\d+)?)\s*(万|w|千|k)?/i);
  if (adM) {
    const v = toCny(adM[1], adM[2]?.toLowerCase());
    if (v !== null) {
      budget.adCny = v;
      notes.push(`自述广告预算 ¥${v}`);
    }
  }
  // 认预算时把"广告预算"那段剔掉，避免把广告预算当成首批资金；
  // 同时先屏蔽重量/尺寸片段（如“1kg”），防止其中的“1k”被误当成 1000 元预算（2026-12-24 评审防呆）
  const budgetText = raw
    .replace(/(?:广告|推广)[^\d]{0,8}\d+(?:\.\d+)?\s*(?:万|w|千|k)?/gi, '')
    .replace(/\d+(?:\.\d+)?\s*(?:kg|公斤|千克|克|g|斤|磅|lb|cm|mm|ml)(?![a-zA-Z])/gi, '');
  const nearNum = '[^\\d，。,;.；]{0,8}'; // 不跨逗号/句号找钱数
  const moneyUnit = '(\\d+(?:\\.\\d+)?)\\s*(万|w|千|k)?';
  // 1) 单独提取明确的「总资金/总投入」进 totalCny（驱动重量/变体随总资金上浮），与首批预算分开
  const totalM = budgetText.match(
    new RegExp(`(?:总资金|总预算|总本金|总投入|可投入资金|可投入|可用资金)${nearNum}${moneyUnit}`, 'i'),
  );
  if (totalM) {
    const tv = toCny(totalM[1], totalM[2]?.toLowerCase());
    if (tv !== null) {
      budget.totalCny = tv;
      notes.push(`自述总资金 ¥${tv}`);
    }
  }
  // 2) 首批预算：说了首批词就按首批金额；只说总资金没单独提首批时沿用总资金（与旧行为一致）
  if (budget.totalCny !== undefined) {
    const firstOnlyM = budgetText.match(new RegExp(`(?:首批|首单|第一次进货)${nearNum}${moneyUnit}`, 'i'));
    if (firstOnlyM) {
      const fv = toCny(firstOnlyM[1], firstOnlyM[2]?.toLowerCase());
      if (fv !== null) {
        budget.firstOrderCny = fv;
        notes.push(`自述首批 ¥${fv}（另记总资金 ¥${budget.totalCny}）`);
      } else {
        budget.firstOrderCny = budget.totalCny;
      }
    } else {
      budget.firstOrderCny = budget.totalCny;
    }
  } else {
    const budgetM2 =
      budgetText.match(new RegExp(`(?:资金|预算|本金|备货|首批)${nearNum}${moneyUnit}`, 'i')) ??
      budgetText.match(/(\d+(?:\.\d+)?)\s*(万|w)\s*(?:元|块|资金|预算)?/i);
    if (budgetM2) {
      const v = toCny(budgetM2[1], budgetM2[2]?.toLowerCase());
      if (v !== null) {
        budget.firstOrderCny = v;
        notes.push(`自述首批/资金 ¥${v}`);
      }
    }
  }
  return budget;
}

function parseCapabilitiesSection(raw) {
  const capabilities = {};
  const CAPS = [
    ['supplyChain', /供应链|工厂|供应商|货源|自有工厂/],
    ['design', /设计|改款|开模|原创/],
    ['content', /拍摄|摄影|内容|美工|视频/],
  ];
  for (const [key, re] of CAPS) {
    const v = mention(raw, re);
    if (v !== undefined) capabilities[key] = v;
  }
  // “需要认证”不等于“我能办认证”。只有明确说能/可以办、有认证能力才解锁。
  const certToken = /\b(?:FDA|CE|UL|CPC|FCC)\b|认证|检测/i;
  const certMention = mention(raw, certToken);
  const certClauses = raw.split(/[。；;，,\n]|但是?|不过|而/).filter((s) => certToken.test(s));
  const canCertify = certClauses.some(
    (s) =>
      !/(?:不能|不可以|不会|没有|没能力|无能力|无认证|缺认证|缺少认证|不办|不做|不需要)/.test(s) &&
      /(?:能|可以|会|有(?:能力|渠道|资源)?).{0,8}(?:办|做|申请)?\s*(?:认证|FDA|CE|UL|CPC|FCC|检测)|(?:认证|FDA|CE|UL|CPC|FCC|检测).{0,4}(?:能|可以|会)(?:做|办|申请)?/i.test(
        s,
      ),
  );
  if (canCertify) capabilities.certification = true;
  else if (certMention !== undefined) capabilities.certification = false;
  return capabilities;
}

function parseExperienceAndRisk(raw) {
  let experience;
  if (/新手|小白|第一次|没做过|刚入行|零经验/.test(raw)) experience = 'none';
  else if (/老手|多年|资深|做了.{0,4}年|pro\b/i.test(raw)) experience = 'pro';
  else if (/做过|有经验|运营过/.test(raw)) experience = 'some';
  let risk;
  if (/保守|稳妥|稳一点|不敢/.test(raw)) risk = 'conservative';
  else if (/激进|敢赌|敢冲|高风险/.test(raw)) risk = 'aggressive';
  else if (/正常|适中/.test(raw)) risk = 'normal';
  return {experience, risk};
}

function parseWeightMoqMargin(raw, notes, constraints, goals) {
  // 重量 / MOQ / 毛利
  const kgM = raw.match(/(\d+(?:\.\d+)?)\s*(?:kg|公斤|千克)/i);
  if (kgM) {
    constraints.maxWeightKg = Number(kgM[1]);
    notes.push(`自述重量上限 ${kgM[1]}kg`);
  }
  const moqM = raw.match(/(?:起订量?|MOQ)[^\d]{0,6}(\d+)/i) ?? raw.match(/(\d+)\s*件起订/i);
  if (moqM) {
    constraints.moqMax = Number(moqM[1]);
    notes.push(`自述起订上限 ${moqM[1]} 件`);
  }
  const marginM = raw.match(/毛利[率]?[^\d]{0,6}(\d+(?:\.\d+)?)\s*%/i);
  if (marginM) {
    goals.minMarginPct = Number(marginM[1]);
    notes.push(`自述目标毛利 ${marginM[1]}%`);
  }
}

function parseTaboosSection(raw) {
  // 明确禁忌：按句拆，句子里有"不碰/禁忌/不要/不做/避免"且带某个禁忌词
  const taboos = [];
  for (const s of raw.split(/[。；;，,\n]|但是?|不过|而/)) {
    if (!/不碰|禁忌|不要|不做|避免|不搞|拒/.test(s)) continue;
    for (const r of TABOO_RULES) if (TABOO_RE[r.key].test(s)) taboos.push(r.key);
  }

  // 默认五类不做，卖家明确说“可以做XX”才逐项解锁。按分句找肯定句，否定句不算。
  const allowedTaboos = [];
  for (const s of raw.split(/[。；;，,\n]|但是?|不过|而/)) {
    if (
      !/(?:允许|接受|能干|能做|可以做|可做|可卖|能卖|可以卖|可以上|能上|也做|也卖|不限制|不限|放宽|解锁|愿意)/.test(s)
    )
      continue;
    if (/(?:不能|不可以|没能力|不会|不做|不碰|不要|避免|禁止|拒绝|不搞|不接|不卖|不买|不经营|不考虑)/.test(s)) continue;
    for (const r of TABOO_RULES) if (TABOO_RE[r.key].test(s)) allowedTaboos.push(r.key);
  }
  return {taboos, allowedTaboos};
}

function parseVariationLimit(raw, constraints) {
  // 变体数：未显式给时由画像层按资金档兜底（兜底线 6）；这里只读卖家明确给的数字或“不限制”。
  // “最多20个变体 / 20个变体以内可以 / 变体多也能做 / 不限制变体”。
  const unit = '(?:变体|子体|规格|颜色)';
  let variationLimit;
  for (const s of raw.split(/[。；;\n，,]/)) {
    if (!new RegExp(unit).test(s)) continue;
    if (/(?:不做|不接受|不能做|不要|避免|禁止|不碰)/.test(s) && !/不限|不限制/.test(s)) continue;
    const limitM =
      s.match(
        new RegExp(
          `(?:最多|至多|不超过|不能超过|不得超过|上限|允许|接受|可接受|可以接受|可做|可以做)\\D{0,8}(\\d{1,4})\\s*个?\\s*${unit}`,
          'i',
        ),
      ) ?? s.match(new RegExp(`(\\d{1,4})\\s*个?\\s*${unit}\\D{0,8}(?:以内|以下|也行|也可以|能接受|可以接受)`, 'i'));
    if (limitM) {
      variationLimit = Number(limitM[1]);
      continue;
    }
    if (
      /不限(?:制)?|随意|都可以|也能做|也能接受|可以接受|允许|能做|可以做|可做|不设上限/.test(s) ||
      (/(?:变体|子体|规格|颜色)多/.test(s) && /也能|能做|可以做|可以接受|接受|允许/.test(s))
    )
      variationLimit = null;
  }
  if (variationLimit !== undefined) constraints.maxVariationCount = variationLimit;
}

function parseIdentityAndRole(raw) {
  // 身份 / 角色
  let identity;
  if (/个人卖家|个人做|一个人/.test(raw)) identity = 'individual';
  else if (/团队|公司|企业/.test(raw)) identity = 'team';
  let role;
  if (/老板|创始人/.test(raw)) role = 'owner';
  else if (/运营/.test(raw)) role = 'operator';
  return {identity, role};
}

function parsePricePreferences(raw, notes, preferences) {
  // 价格偏好
  const priceM = raw.match(/(\d+(?:\.\d+)?)\s*(?:美元|美金|刀|usd|\$)[^\d]{0,6}(?:以上|起)/i);
  if (priceM) {
    preferences.priceMin = Number(priceM[1]);
    notes.push(`自述售价 ≥ $${priceM[1]}`);
  }
  if (/小件|轻小|包装小/.test(raw)) preferences.smallParcel = true;
}

function collectProfileUnknown({budget, capabilities, experience, risk, constraints, goals}) {
  const unknown = [];
  if (budget.firstOrderCny === undefined) unknown.push('首批预算/资金');
  if (budget.adCny === undefined) unknown.push('广告预算');
  for (const [key, label] of [
    ['supplyChain', '供应链'],
    ['design', '设计/改款'],
    ['content', '内容/拍摄'],
    ['certification', '认证'],
  ]) {
    if (capabilities[key] === undefined) unknown.push(label);
  }
  if (experience === undefined) unknown.push('经验');
  if (risk === undefined) unknown.push('风险偏好');
  if (constraints.maxWeightKg === undefined) unknown.push('重量上限');
  if (goals.minMarginPct === undefined) unknown.push('目标毛利');
  return unknown;
}

/** 显式参数优先，自述只补空位 */
export function mergeProfileInput(input = {}, parsed = {}) {
  const out = {...input};
  out.budget = {...(input.budget ?? {})};
  if (out.budget.firstOrderCny === undefined || out.budget.firstOrderCny === null)
    out.budget.firstOrderCny = parsed.budget?.firstOrderCny;
  if (out.budget.adCny === undefined || out.budget.adCny === null) out.budget.adCny = parsed.budget?.adCny;
  if ((out.budget.totalCny === undefined || out.budget.totalCny === null) && parsed.budget?.totalCny != null)
    out.budget.totalCny = parsed.budget.totalCny;
  out.capabilities = {...(input.capabilities ?? {})};
  for (const key of ['supplyChain', 'design', 'content', 'certification']) {
    if (out.capabilities[key] === undefined && parsed.capabilities?.[key] !== undefined)
      out.capabilities[key] = parsed.capabilities[key];
  }
  out.constraints = {...(input.constraints ?? {})};
  if (out.constraints.maxWeightKg == null) out.constraints.maxWeightKg = parsed.constraints?.maxWeightKg;
  if (out.constraints.moqMax == null) out.constraints.moqMax = parsed.constraints?.moqMax;
  if (out.constraints.maxVariationCount === undefined && parsed.constraints?.maxVariationCount !== undefined)
    out.constraints.maxVariationCount = parsed.constraints.maxVariationCount;
  out.goals = {...(input.goals ?? {})};
  if (out.goals.minMarginPct == null) out.goals.minMarginPct = parsed.goals?.minMarginPct;
  out.preferences = {...(parsed.preferences ?? {}), ...(input.preferences ?? {})};
  out.taboos = [...new Set([...(Array.isArray(input.taboos) ? input.taboos : []), ...(parsed.taboos ?? [])])];
  out.allowedTaboos = [
    ...new Set([...(Array.isArray(input.allowedTaboos) ? input.allowedTaboos : []), ...(parsed.allowedTaboos ?? [])]),
  ];
  if (out.experience === undefined) out.experience = parsed.experience;
  if (out.risk === undefined) out.risk = parsed.risk;
  return out;
}

/** 自述 + 显式参数 → 完整画像（profile/policy/assumptions） */
export function buildProfileFull(input = {}) {
  const parsed = input.description ? parseSellerProfile(input.description) : {};
  const merged = mergeProfileInput(input, parsed);
  const {profile, policy, assumptions} = buildProfile(merged);
  profile.description = input.description ?? null;
  profile.parsed = parsed;
  profile.identity = parsed.identity ?? input.identity ?? null;
  profile.role = parsed.role ?? input.role ?? null;
  profile.preferences = parsed.preferences ?? {};
  const extra = [];
  if (parsed.notes?.length) extra.push(...parsed.notes.map((n) => `自述：${String(n).replace(/^自述[：:]?/, '')}`));
  if (parsed.unknown?.length) extra.push(`自述里没提到：${parsed.unknown.join('、')}（按默认/没有处理）`);
  // 自述里已经说过的字段，不再重复"没说…按默认"
  const said = [];
  if (parsed.budget?.firstOrderCny !== undefined) said.push(/^没说首批预算/);
  if (parsed.budget?.adCny !== undefined) said.push(/^没说广告预算/);
  for (const [key, label] of [
    ['supplyChain', '供应链'],
    ['design', '设计/改款'],
    ['content', '内容/拍摄'],
    ['certification', '认证'],
  ]) {
    if (parsed.capabilities?.[key] !== undefined) said.push(new RegExp(`^没说${label}能力`));
  }
  if (merged.experience !== undefined) said.push(/^没说经验/);
  if (merged.risk !== undefined) said.push(/^没说风险偏好/);
  if (parsed.constraints?.maxWeightKg !== undefined) said.push(/^没说重量上限/);
  if (parsed.constraints?.moqMax !== undefined) said.push(/^没说起订量上限/);
  if (parsed.goals?.minMarginPct !== undefined) said.push(/^没说目标毛利/);
  const kept = assumptions.filter((a) => !said.some((re) => re.test(a)));
  return {profile, policy, assumptions: [...extra, ...kept]};
}
