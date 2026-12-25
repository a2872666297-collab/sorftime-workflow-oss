// tasks-nonamazon.mjs — 从 local/tasks.mjs 拆出的本地任务定义（2026-12-25 模块规模治理；公开出口由 tasks.mjs 再导出）

import {words, wordVariants} from './tasks-prompt.mjs';
import {squeeze, stripIndex, validateById, parseRankOrder} from './tasks-helpers.mjs';

export function checkTag(row, source) {
  const type = squeeze(row?.product_type).toLowerCase();
  const part = row?.is_part_or_accessory ?? null;
  const pack = row?.is_multipack ?? null;
  const count = words(type).length;
  // 提示词要 1 到 4 个词，校验放宽到 6 个：2026-11-25 实测标题长的品（金属转向拉杆那类）模型会给 7 个词
  if (!type || type.length > 60 || count < 1 || count > 6) return {error: 'product_type 必须是 1 到 6 个英文词'};
  if (!(part === null || typeof part === 'boolean') || !(pack === null || typeof pack === 'boolean')) {
    return {error: '是不是配件、是不是多件装，只能是 true / false / null'};
  }
  // 只许用标题里原有的词：防止模型自己概括出一个标题里没有的品名
  const allowed = new Set(words(source.title).flatMap((w) => [...wordVariants(w)]));
  if (!words(type).every((w) => allowed.has(w))) return {error: `product_type 里有标题中没有的词：${type}`};
  return {value: {productType: type, isPartOrAccessory: part, isMultipack: pack}};
}

export const productTagging = Object.freeze({
  name: 'product-tagging',
  version: 1,
  count: (input) => input?.items?.length ?? 0,
  build({items}) {
    return [
      {
        role: 'system',
        content:
          'You tag e-commerce product listings for a market research report. Use only the title. ' +
          'product_type: a short English noun phrase of 1 to 4 words copied word for word from the title, ' +
          'naming the product itself, not the brand and not the pack size. ' +
          'is_part_or_accessory: true only if the listing is a replacement part, accessory or attachment for another product, ' +
          'not a complete usable product by itself. ' +
          'is_multipack: true only if the title says several identical units or a set are included. ' +
          'Use null when unsure. Return one entry for every id, in the same order. Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify(items) +
          '\nSchema: {"items":[{"id":"...","product_type":"...","is_part_or_accessory":true,"is_multipack":false}]}',
      },
    ];
  },
  validate(output, input) {
    return validateById({
      output,
      outputKey: 'items',
      sources: input.items,
      check: checkTag,
      pack: (rows, untagged) => ({items: rows.map(stripIndex), untagged}),
    });
  },
});

export const INTENTS = Object.freeze(['core', 'scene', 'feature', 'audience', 'brand', 'other']);

export const keywordGrouping = Object.freeze({
  name: 'keyword-grouping',
  version: 1,
  count: (input) => input?.keywords?.length ?? 0,
  build({keywords}) {
    return [
      {
        role: 'system',
        content:
          'You group Amazon search keywords that belong to one product category. Put every keyword into exactly one group. ' +
          'intent must be one of: core (names the product itself), scene (where, when or for what occasion it is used), ' +
          'feature (material, size, color, style or function), audience (who it is for), ' +
          'brand (contains a brand name, for example Yeti or Stanley), other. ' +
          // 2026-11-25 实测：不写这一句，组名只会把 intent 直译出来（"使用场景"），看不出组里是什么
          'name is a short Chinese label of at most 10 characters that says what the keywords in the group have in common; ' +
          'do not just translate the intent. ' +
          'Copy each keyword exactly as given: never translate, never rewrite, never change the case. ' +
          'Never add keywords that are not in the input. Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({keywords}) + '\nSchema: {"groups":[{"intent":"core","name":"...","keywords":["..."]}]}',
      },
    ];
  },
  validate(output, input) {
    const allowed = new Set(input.keywords.map((k) => String(k).toLowerCase()));
    const owner = new Map();
    const groups = [];
    const dropped = [];
    const listed = Array.isArray(output?.groups) ? output.groups : [];
    for (const g of listed) {
      const intent = String(g?.intent ?? '').toLowerCase();
      const name = squeeze(g?.name);
      if (!INTENTS.includes(intent) || !name || [...name].length > 10) {
        dropped.push({item: name || null, reason: '分组缺 intent，或 name 不是 1 到 10 个字'});
        continue;
      }
      const keywords = [];
      for (const k of Array.isArray(g?.keywords) ? g.keywords : []) {
        const key = String(k).toLowerCase();
        if (!allowed.has(key)) {
          dropped.push({item: key, reason: `输入里没有这个词，已丢弃（组：${name}）`});
        } else if (owner.has(key)) {
          dropped.push({item: key, reason: `已经分在「${owner.get(key)}」，重复的这条丢弃`});
        } else {
          owner.set(key, name);
          keywords.push(key);
        }
      }
      if (keywords.length) groups.push({intent, name, keywords});
    }
    if (!groups.length)
      return {ok: false, errors: ['没有一个分组通过校验', ...dropped.slice(0, 5).map((d) => `${d.item}: ${d.reason}`)]};
    const unassigned = [...allowed].filter((k) => !owner.has(k));
    return {
      ok: true,
      value: {groups, unassigned, coverage: allowed.size ? Math.round((owner.size / allowed.size) * 100) / 100 : null},
      dropped,
    };
  },
});

export const supplyMatch = Object.freeze({
  name: 'supply-match',
  version: 1,
  count: (input) => (input?.product && input?.offer ? 1 : 0),
  build({product, offer}) {
    return [
      {
        role: 'system',
        content:
          'Decide whether a Chinese 1688 offer title describes the same kind of product as an Amazon listing title written in English. ' +
          'same=true only if it is the same product type and the same material/form (marble coasters vs marble coasters), ' +
          'even if wording, brand or pack size differ. ' +
          'same=false if it is a different product type, a different material, a part or accessory, or a bundle that changes the unit being sold. ' +
          'reason: one short Chinese sentence, at most 40 characters, saying what matches or what differs. ' +
          'Output JSON only.',
      },
      {
        role: 'user',
        content: `${JSON.stringify({amazon_title: product, offer_title: offer})}\nSchema: {"same":true,"reason":"..."}`,
      },
    ];
  },
  validate(output) {
    const same = output?.same;
    const reason = squeeze(output?.reason);
    if (typeof same !== 'boolean' || !reason) return {ok: false, errors: ['same 必须是 true/false，reason 不能为空']};
    if ([...reason].length > 60) return {ok: false, errors: ['reason 超过 60 字']};
    return {ok: true, value: {same, reason}, dropped: []};
  },
});

export const REDDIT_VERDICTS = Object.freeze(['demand', 'usage', 'mention', 'unrelated']);

export const redditRelevance = Object.freeze({
  name: 'reddit-relevance',
  version: 1,
  count: (input) => input?.posts?.length ?? 0,
  build({product, posts}) {
    return [
      {
        role: 'system',
        content:
          'You judge whether Reddit posts found by keyword search are real evidence about a product. ' +
          'Keyword search returns many posts that merely contain the word, so judge the meaning, not the word. ' +
          'Pick exactly one verdict per post: ' +
          'demand = the author is asking about, comparing or choosing this kind of product because they may buy it; ' +
          'usage = the author owns or uses this kind of product, including complaints, praise and comparisons; ' +
          'mention = the word appears but the post is really about something else; ' +
          'unrelated = keyword coincidence, the post has nothing to do with this product. ' +
          'If the post is about a different object that happens to share the name (a person, a place, a metaphor), use mention or unrelated, never demand or usage. ' +
          'reason: one short Chinese sentence of at most 30 characters quoting what in the post decided it. ' +
          'Return one entry for every id, in the same order. Output JSON only.',
      },
      {
        role: 'user',
        content: JSON.stringify({product, posts}) + '\nSchema: {"items":[{"id":1,"verdict":"usage","reason":"..."}]}',
      },
    ];
  },
  validate(output, input) {
    return validateById({
      output,
      outputKey: 'items',
      sources: input.posts,
      check: (row) => {
        const verdict = String(row?.verdict ?? '').toLowerCase();
        const reason = squeeze(row?.reason);
        if (!REDDIT_VERDICTS.includes(verdict)) return {error: `verdict 只能是 ${REDDIT_VERDICTS.join(' / ')}`};
        if (!reason || [...reason].length > 40) return {error: 'reason 必须是 1 到 40 字'};
        return {value: {verdict, reason}};
      },
      pack: (rows, untagged) => ({items: rows.map(stripIndex), untagged}),
    });
  },
});

export const redditInput = (rows, product) => ({
  product: squeeze(product),
  posts: (Array.isArray(rows) ? rows : [])
    .map((r) => squeeze(String(r?.summary ?? '').slice(0, 240)))
    .filter(Boolean)
    .map((text, i) => ({id: i + 1, text})),
});

export function summarizeRedditRelevance(res) {
  const items = res?.value?.items ?? [];
  const count = (v) => items.filter((x) => x.verdict === v).length;
  const demand = count('demand');
  const usage = count('usage');
  const weak = count('mention') + count('unrelated');
  return {
    ok: items.length > 0,
    judged: items.length,
    demand,
    usage,
    weak,
    evidence: demand + usage,
    examples: items.filter((x) => x.verdict === 'demand' || x.verdict === 'usage').slice(0, 4),
    dropped: res?.dropped ?? [],
    note:
      items.length === 0
        ? '本地模型没判出可用结论，退回宽/严口径'
        : `本地模型判了 ${items.length} 条：真实购买/使用 ${demand + usage} 条（求购 ${demand} / 在用 ${usage}），只是提到或无关 ${weak} 条。这些是语义判断，不是平台标注`,
  };
}

export const categoryRelevance = Object.freeze({
  name: 'category-relevance',
  version: 1,
  count: (input) => input?.categories?.length ?? 0,
  build({direction, categories}) {
    return [
      {
        role: 'system',
        content:
          'A marketplace category search returned these category names for a product direction. ' +
          'The search is fuzzy, so some categories are unrelated. ' +
          'For each category decide whether a seller looking for that product direction could actually source or sell in it. ' +
          'related=true when the category is where that kind of product is listed, even if the wording differs from the direction. ' +
          'related=false when it is a different product family that only shares a word, or when the direction word is used in another sense. ' +
          'reason: one short Chinese sentence of at most 30 characters saying why. ' +
          'Return one entry for every id. Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({direction, categories}) + '\nSchema: {"items":[{"id":1,"related":true,"reason":"..."}]}',
      },
    ];
  },
  validate(output, input) {
    return validateById({
      output,
      outputKey: 'items',
      sources: input.categories,
      check: (row) => {
        const related = row?.related;
        const reason = squeeze(row?.reason);
        if (typeof related !== 'boolean') return {error: 'related 必须是 true / false'};
        if (!reason || [...reason].length > 40) return {error: 'reason 必须是 1 到 40 字'};
        return {value: {related, reason}};
      },
      pack: (rows, untagged) => ({items: rows.map(stripIndex), untagged}),
    });
  },
});

export const categoryInput = (direction, names) => ({
  direction: squeeze(direction),
  categories: (Array.isArray(names) ? names : [])
    .map((name) => squeeze(name))
    .filter(Boolean)
    .map((name, i) => ({id: i + 1, name})),
});

export function relatedCategoryNames(res, input) {
  const out = new Set();
  const byId = new Map((input?.categories ?? []).map((c) => [String(c.id), c.name]));
  for (const item of res?.value?.items ?? []) {
    if (!item.related) continue;
    const name = byId.get(String(item.id));
    if (name) out.add(name);
  }
  return out;
}

export const categoryScreen = Object.freeze({
  name: 'category-screen',
  version: 3,
  count: (input) => input?.categories?.length ?? 0,
  build({categories}) {
    return [
      {
        role: 'system',
        content:
          'You screen Amazon subcategories for a beginner Chinese seller (no factory, no brand, no certifications, small budget). ' +
          'Each category may include an optional "context" (industry/direction) to disambiguate its meaning. ' +
          'Set block=true ONLY if most products in that subcategory belong to one of these restricted groups: ' +
          '1) electronics, batteries, electric/powered, wireless, laser, ultrasonic, or electronic repellent devices; ' +
          '2) human apparel, clothing, footwear, wristbands/headbands, or fashion bags worn by humans (note: pet carriers/mats and craft/desk storage bags or organizers are NOT human apparel); ' +
          '3) medical, first-aid, pharma, supplements, food, cosmetics, or chemicals; ' +
          '4) baby/kids products or human toys (note: pet toys/accessories are ALLOWED, do NOT block pet items); ' +
          '5) oversized heavy furniture/appliances or fragile glass/ceramic; ' +
          '6) disposable consumables or shredded packing filler; ' +
          '7) direct food-contact tableware, cutlery, cooking utensils, salad servers/tongs, cookware, plates, bowls, cups, or drinkware (note: non-contact kitchen storage racks, drawer dividers, utensil holders, coasters, and placemats are ALLOWED); ' +
          '8) (2026-12-06) weapons: guns, firearms, ammunition, magazines as ammunition, gun parts, holsters, gun cleaning kits, gun safes or cases, rifle scopes and sights, stun guns, pepper spray, batons; ' +
          'or tobacco, e-cigarettes, vapes, hookah, drug paraphernalia; or adult products; or used / refurbished / recycled second-hand goods ' +
          '(note: racks and holders for reading magazines, glue guns, heat guns, and spray guns are ALLOWED and are NOT in this group). ' +
          'Do NOT block normal non-electric home, pet, garden, office, or craft organizers, racks, mats, holders, feeders, nets, or cleaning tools ' +
          'even if the name mentions shower, plant, desk, or pet. ' +
          'Write a short Chinese reason FIRST (at most 25 characters), then block (true or false). ' +
          'Return one entry for every id. Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({categories}) + '\nSchema: {"items":[{"id":1,"reason":"属于食品接触餐具","block":true}]}',
      },
    ];
  },
  validate(output, input) {
    return validateById({
      output,
      outputKey: 'items',
      sources: input.categories,
      check: (row) => {
        const block = row?.block;
        const reason = squeeze(row?.reason);
        if (typeof block !== 'boolean') return {error: 'block 必须是 true / false'};
        if (!reason || [...reason].length > 40) return {error: 'reason 必须是 1 到 40 字'};
        return {value: {block, reason}};
      },
      pack: (rows, untagged) => ({items: rows.map(stripIndex), untagged}),
    });
  },
});

export const categoryScreenInput = (names) => ({
  categories: (Array.isArray(names) ? names : [])
    .map((entry) => {
      if (entry && typeof entry === 'object') {
        const name = squeeze(entry.name);
        const context = squeeze(entry.context ?? entry.direction ?? '');
        return name ? (context ? {name, context} : {name}) : null;
      }
      const name = squeeze(entry);
      return name ? {name} : null;
    })
    .filter(Boolean)
    .map((item, i) => ({id: i + 1, ...item})),
});

export function blockedCategories(res, input) {
  const out = new Map();
  const byId = new Map((input?.categories ?? []).map((c) => [String(c.id), c.name]));
  for (const item of res?.value?.items ?? []) {
    if (!item.block) continue;
    const name = byId.get(String(item.id));
    if (name) out.set(name, item.reason);
  }
  return out;
}

export const RISK_TAGS = Object.freeze([
  'electric',
  'battery',
  'liquid',
  'kids',
  'human-apparel',
  'food-contact',
  'vehicle-fit',
  'fragile',
  'oversized',
  'bulky-set',
  'branded',
  'none',
]);

export const WEIGHT_GUESSES = Object.freeze(['light', 'medium', 'heavy', 'unknown']);

export const candidateRank = Object.freeze({
  name: 'candidate-rank',
  version: 1,
  count: (input) => input?.rows?.length ?? 0,
  build({category, limits, rows}) {
    return [
      {
        role: 'system',
        content:
          'You rank Amazon product candidates that all sit in ONE subcategory, for a beginner Chinese private-label seller ' +
          '(no factory, no brand, no certifications, small first order). The next step verifies candidates one by one with a paid API call ' +
          'that returns shipped weight, parcel size and the FBA fee, and stops at the first product that passes. ' +
          'So put FIRST the products most likely to pass: a small light parcel (see limits.weight_kg_max), a plain generic item any factory can make, ' +
          'nothing electric or battery powered, no liquids, no kids products, no human apparel or sized clothing, no food-contact items, ' +
          'no vehicle-specific fit, nothing fragile (glass, ceramic), no oversized furniture, no bulky multi-pack that ships as a heavy box. ' +
          'Prefer mid-band prices over the cheapest listings (tiny cheap items fail the fulfillment-fee share check). ' +
          'Use only the title and the numbers given. Fields named in "missing_fields" were not returned (missing/sentinel); treat them as unknown, not zero. ' +
          '"order" must list every id from most to least promising. ' +
          'For each id also give a weight guess (light / medium / heavy / unknown), risk tags from the allowed list (or ["none"]), ' +
          'and a short Chinese reason (at most 30 characters). Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({category, limits, rows}) +
          '\nAllowed risk tags: ' +
          RISK_TAGS.join(', ') +
          '\nSchema: {"order":[3,1,2],"items":[{"id":3,"weight":"light","risks":["none"],"reason":"小件塑料，白牌常见"}]}',
      },
    ];
  },
  validate(output, input) {
    const {ids, idSet, dropped, order} = parseRankOrder(output, input);
    if (!order.length)
      return {
        ok: false,
        errors: ['order 里没有一条有效 id', ...dropped.slice(0, 5).map((d) => `${d.id}: ${d.reason}`)],
      };
    const notes = {};
    for (const item of Array.isArray(output?.items) ? output.items : []) {
      const id = String(item?.id ?? '');
      if (!idSet.has(id)) {
        dropped.push({id: id || null, reason: 'id 不在输入里'});
        continue;
      }
      const weight = squeeze(item?.weight).toLowerCase();
      if (!WEIGHT_GUESSES.includes(weight)) {
        dropped.push({id, reason: `weight 只能是 ${WEIGHT_GUESSES.join(' / ')}`});
        continue;
      }
      const risks = (Array.isArray(item?.risks) ? item.risks : [])
        .map((x) => squeeze(x).toLowerCase())
        .filter((x) => x && x !== 'none');
      const unknown = risks.filter((x) => !RISK_TAGS.includes(x));
      if (unknown.length) {
        dropped.push({id, reason: `risks 里有标签表里没有的：${unknown.join(',')}`});
        continue;
      }
      notes[id] = {weight, risks: risks.length ? risks : ['none'], reason: squeeze(item?.reason).slice(0, 60)};
    }
    // 没被排进去的接在后面、按输入顺序：排序只决定先查谁，不许让哪个候选凭空消失
    for (const id of ids) if (!order.includes(id)) order.push(id);
    return {ok: true, value: {order, notes}, dropped};
  },
});

export const candidateRankInput = (rows, {category = null, narrow = {}} = {}) => ({
  category: squeeze(category),
  limits: {
    weight_kg_max: narrow.weightKgMax ?? null,
    price_min: narrow.priceMin ?? null,
    price_max: narrow.priceMax ?? null,
  },
  rows: (Array.isArray(rows) ? rows : []).map((row, i) => {
    const out = {id: i + 1, title: squeeze(row?.title)};
    const missingFields = [];
    for (const [key, value] of [
      ['price', row?.price],
      ['reviews', row?.reviewCount],
      ['star', row?.star],
      ['sales_per_month', row?.salesMonthly],
      ['months_since_launch', row?.ageMonths],
    ]) {
      const n = Number(value);
      if (value !== null && value !== undefined && value !== '' && Number.isFinite(n) && n > 0) out[key] = n;
      else missingFields.push(key);
    }
    if (missingFields.length) out.missing_fields = missingFields;
    const brand = squeeze(row?.brand);
    if (brand) out.brand = brand;
    return out;
  }),
});
