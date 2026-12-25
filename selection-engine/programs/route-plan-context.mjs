// route-plan-context.mjs — 路由计划的画像/意图/步骤/缺参问题四段子步骤（从 route-plan.mjs 拆出，行为不变）
import {parseLink, extractGoods} from './link-parse.mjs';
import {parseCapitalUsd, parseTargetMarginPct} from './budget-parse.mjs';
import {resolveProfile, recommendPlaybook, checkPlaybookFit} from './seller-profile.mjs';
import {DEFAULT_PACKAGE, INTENTS, STAGE, matchIntents, platformsFrom, termFrom} from './route-language.mjs';

export function resolvePlanContext(utterance, flags) {
  // 卖家丢链接（最常见）：先离线解析成 平台 + 商品 id；解析不了就直说，不猜
  const link = parseLink(flags.url ? String(flags.url) : utterance);
  const fromLink = link.ok ? {platform: link.platform, site: link.site, id: link.id} : null;
  // 店铺语义在解析画像之前就要知道，否则 myShop 存不进画像
  const ownsShopEarly = /我的店|我的店铺|自家店|自己店/.test(String(utterance ?? ''));
  const shopEntityEarly = link.ok && link.kind === 'shop' ? link.sellerId : null;
  const savedShopEarly = flags.savedProfile?.myShop ?? null;
  const shopRefEarly = shopEntityEarly ?? (ownsShopEarly ? savedShopEarly : null);
  const mentionedList = platformsFrom(utterance);
  const mentioned = mentionedList[0] ?? null;
  const eff = {
    ...flags,
    platform: flags.platform ?? fromLink?.platform ?? mentioned,
    site: flags.site ?? fromLink?.site,
    id: flags.id ?? fromLink?.id,
  };

  const profileInput = {};
  if (eff.platform) profileInput.platform = String(eff.platform);
  if (eff.site) profileInput.site = String(eff.site);
  if (flags.mode) profileInput.mode = String(flags.mode);
  if (flags['capital-cap'] !== undefined) profileInput.capitalCapUsd = Number(flags['capital-cap']);
  // 话里提到的预算也算卖家说的（'预算一万' / '5000 美金'）
  const capitalMention = flags['capital-cap'] === undefined ? parseCapitalUsd(utterance) : null;
  // 人民币预算但没实时汇率：不按默认 $500 跑，也不拿固定汇率兜底——直接要求联网
  if (capitalMention && capitalMention.usd === null)
    throw new Error('人民币预算需要联网汇率才能按预算判：请联网后重跑，或改说美元预算 / 用 --capital-cap');
  const marginTarget =
    flags['margin-pct'] !== undefined ? Number(flags['margin-pct']) : parseTargetMarginPct(utterance);
  if (capitalMention?.usd) profileInput.capitalCapUsd = capitalMention.usd;
  if (flags.factory !== undefined) profileInput.factory = flags.factory === true || flags.factory === 'true';
  if (flags['own-brand'] !== undefined)
    profileInput.ownBrand = flags['own-brand'] === true || flags['own-brand'] === 'true';
  // 卖家说"这是我的店"：店铺 id 记进画像（--remember 才落盘）
  if (shopEntityEarly && ownsShopEarly) profileInput.myShop = shopEntityEarly;

  // 画像优先级：命令行 > 上次存的画像文件 > 默认（卖家说过一次就不用重说）
  const saved = flags.savedProfile ?? null;
  const merged = {...(saved ?? {}), ...profileInput};
  const resolved = resolveProfile(merged);
  const {profile} = resolved;

  // 打法：卖家说了就做适配检查；没说就按画像推荐
  const saidMode = INTENTS ? String(flags.mode ?? '').trim() : '';
  const playbook = saidMode
    ? {mode: saidMode, check: checkPlaybookFit(saidMode, profile), picked: saidMode}
    : {mode: null, recommend: recommendPlaybook(profile), picked: recommendPlaybook(profile).primary.id};
  return {
    mentionedList,
    shopRefEarly,
    shopEntityEarly,
    savedShopEarly,
    ownsShopEarly,
    saved,
    marginTarget,
    capitalMention,
    playbook,
    resolved,
    profile,
    eff,
    link,
  };
}

export function resolvePlanIntent(utterance) {
  // 意图
  const hits = matchIntents(utterance);
  const primary = hits.length
    ? {intent: hits[0].intent, matched: hits[0].matched, fallback: false}
    : {intent: DEFAULT_PACKAGE, matched: [], fallback: true};

  // 两个以上商品 → 对比模式：各跑一次单品档案（不做胜负判断，口径不同不硬比）
  const goods = extractGoods(utterance);
  const compareMode = goods.length >= 2;

  // 第二个问题也一起接：只合并"同样命中"的意图，去重后接在后面
  const secondary = hits
    .slice(1)
    .map((h) => h.intent)
    .filter((it) => !primary.intent.stages.every((s) => it.stages.includes(s)));
  // 合并后按"先修基础、后看投放"排序：Listing→关键词→评论→定价→竞争→上市→备货→合规→广告→跨平台→品牌→站外
  const CHAIN_ORDER = Object.fromEntries(
    'select listing keywords reviews pricing competition launch replenish compliance ads crossplatform brand social'
      .split(' ')
      .map((k, i) => [k, i + 1]),
  );
  const mergedStages = [...new Set([...primary.intent.stages, ...secondary.flatMap((it) => it.stages)])]
    .sort((a, b) => (CHAIN_ORDER[a] ?? 99) - (CHAIN_ORDER[b] ?? 99))
    .slice(0, 6);
  const mergedMatched = [
    ...new Set([
      ...primary.matched,
      ...secondary.flatMap((it) =>
        it.patterns.filter((p) => String(utterance).toLowerCase().includes(p.toLowerCase())),
      ),
    ]),
  ];
  const chosen = {...primary, matched: mergedMatched, intent: {...primary.intent, stages: mergedStages}};
  return {chosen, goods, compareMode, secondary};
}

export function buildPlanSteps(opts) {
  const {utterance, chosen, eff, flags, profile, playbook, link, marginTarget, shopRefEarly} = opts;
  const {capitalMention} = opts;
  // 步骤：环节 + 参数（卖家给了的标 given，没给的用默认并标 default）
  const term = termFrom(utterance);
  // 有商品链接但没听懂问题（走了默认套餐）→ 先做 Listing 诊断，不扫整轮选品
  if (chosen.fallback && extractGoods(utterance).length === 1) {
    chosen.intent = {...chosen.intent, id: 'listing-check', stages: ['listing'], matched: ['给了商品链接']};
    chosen.fallback = false;
  }
  // 店铺（链接或上次记住的）：先按品牌/店铺意图走，否则步骤会按默认选品生成
  if (shopRefEarly) chosen.intent = {...chosen.intent, id: 'brand-shop', stages: ['brand']};

  const steps = chosen.intent.stages.map((key) => {
    const st = STAGE[key];
    const args = {};
    const given = [];
    const defaults = [];
    const setIf = (name, from, value) => {
      if (value !== undefined && value !== null && value !== '') {
        args[name] = String(value);
        if (from === 'given') given.push(name);
        else defaults.push(name);
      }
    };
    setIf('id', eff.id ? (flags.id ? 'given' : 'linked') : 'default', eff.id);
    // 平台/站点必须传：跨平台链接不传就会按亚马逊跑
    // 平台/站点：非默认才传（amazon US 是默认，不传=默认）
    const pf = String(profile.platform ?? 'amazon').toLowerCase();
    if (pf && pf !== 'amazon') {
      args.platform = pf;
      defaults.push('platform');
    }
    const siteVal = profile.site ? String(profile.site) : null;
    if (siteVal && !(pf === 'amazon' && siteVal === 'US')) {
      args.site = siteVal;
      defaults.push('site');
    }
    setIf('keyword', flags.keyword ? 'given' : 'default', flags.keyword);
    // 合规要按词查：没有 --keyword 就用链接里的商品名（不是编，链接自带）
    if (key === 'compliance' && !args.keyword && link.ok && link.kind === 'product' && link.slug) {
      args.keyword = link.slug;
      defaults.push('keyword');
    }
    if (key === 'ads' && Number.isFinite(marginTarget)) {
      args['margin-pct'] = String(marginTarget);
      given.push('margin-pct');
    }
    if (key === 'select') {
      args.preset = flags.preset
        ? String(flags.preset)
        : playbook.picked === '铺货'
          ? 'selection-white-label'
          : playbook.picked === '精品'
            ? 'selection-brand'
            : 'selection-hidden-profit-index';
      (flags.preset ? given : defaults).push('preset');
      if (term) {
        args.term = term;
        given.push('term');
      }
      // 首单上限按画像走：AI 不替卖家假设 500
      if (profile.ownBrand) {
        args['own-brand'] = true;
        given.push('own-brand');
      }
      if (profile.factory) {
        args.factory = true;
        given.push('factory');
      }
      if (profile.brandAuthorized) {
        args['brand-authorized'] = true;
        given.push('brand-authorized');
      }
      if (Number.isFinite(Number(profile.capitalCapUsd))) {
        args['capital-cap'] = String(profile.capitalCapUsd);
        (capitalMention || flags['capital-cap'] !== undefined ? given : defaults).push('capital-cap');
      }
    }
    return {stage: st, args, given, defaults};
  });
  return {steps, term};
}

export function collectPlanQuestions({steps, link, term, chosen, entity, eff, resolved, profile}) {
  // 缺参数：只问 1–2 个决定分叉的
  const missing = [];
  const questions = [];
  for (const step of steps) {
    if (['stage'].includes(step.stage.program) && !step.args.id && !step.args.keyword) {
      missing.push(`${step.stage.name} 需要一个商品：ASIN / 商品 id`);
    }
  }
  if (link.ok && link.kind === 'category' && !term) {
    questions.push('类目给到了，但没说是这个类目里的什么方向（例如收纳/置物架）——不给的话我按默认方向词扫');
  }
  if (chosen.intent.id === 'brand-shop' && entity && !eff.id) {
    questions.push(`想判 ${entity} 的品牌/店铺布局，需要一个具体商品（ASIN 或链接）；只给名字我只能出店铺画像`);
  } else if (!link.ok && link.note && link.note.includes('短链')) {
    questions.push('这是短链，点开后把完整链接贴给我（或直接给商品 id）');
  } else if (missing.length) {
    questions.push('有具体商品吗？（给我一个 ASIN 或链接，我直接跑；没有的话我先按方向词扫一轮）');
  }
  if (chosen.fallback) questions.push('你想先看哪个：① 有什么好做的 ② 手上这个品能不能做 ③ 没单怎么办');
  const assumptions = resolved.assumed.map((k) => `${k}=${profile[k]}`);
  return {missing, questions, assumptions};
}
