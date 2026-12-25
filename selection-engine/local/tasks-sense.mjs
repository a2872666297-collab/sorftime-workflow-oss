// tasks-sense.mjs — 从 local/tasks.mjs 拆出的本地任务定义（2026-12-25 模块规模治理；公开出口由 tasks.mjs 再导出）
import {squeeze, stripIndex, validateById} from './tasks-helpers.mjs';
export const SELLER_SENSE_CODES = Object.freeze([
  'weapon',
  'gun-gear',
  'self-defense',
  'tobacco-vape',
  'adult',
  'used-refurb',
  'brand-ip',
  'freight-sensitive',
  'regulated',
  'other',
  'none',
]);
export const SELLER_SENSE_VERDICTS = Object.freeze(['pass', 'veto', 'check']);
export const SELLER_SENSE_ALWAYS = Object.freeze(new Set(['weapon', 'self-defense', 'tobacco-vape', 'used-refurb']));
export const SELLER_SENSE_LABELS = Object.freeze({
  weapon: '枪械弹药',
  'gun-gear': '涉枪周边',
  'self-defense': '防身警械',
  'tobacco-vape': '烟具电子烟',
  adult: '成人用品',
  'used-refurb': '二手翻新回收',
  'brand-ip': '品牌或版权',
  'freight-sensitive': '头程敏感货',
  regulated: '要认证资质',
  other: '其它',
  none: '',
});
export const SELLER_LENS =
  'You are a Chinese cross-border e-commerce seller: you buy unbranded generic products from factories on 1688, ship them by sea or air freight to Amazon US FBA, and sell them under your own label. ' +
  'For each Amazon listing title decide: would you take this product? Judge only from the Chinese seller point of view — ' +
  'can it be bought from Chinese factories and exported without a special license, will ordinary freight forwarders take it, will Amazon allow it and keep it listed, ' +
  'and can an unbranded seller copy the product without infringing someone else brand, design or content. ' +
  'Do NOT judge price, weight, reviews or demand; other steps do that.\n' +
  'verdict "veto" (a private-label seller must not do it), code one of: ' +
  'weapon (real guns, ammunition, magazines, gun parts, suppressors, replica / airsoft / toy guns); ' +
  'self-defense (stun guns, tasers, pepper spray, batons, knuckles, self-defense keychains); ' +
  'tobacco-vape (tobacco, e-cigarettes, vapes, hookah, bongs, herb grinders, drug paraphernalia); ' +
  'used-refurb (used, refurbished, recycled, second-hand goods, resale or liquidation lots); ' +
  'other (anything else plainly not for you — explain).\n' +
  'verdict "check" (risky or unclear; do not count it as a safe pick until a person confirms), code one of: ' +
  'gun-gear (holsters, gun cleaning kits, gun safes or cases, slings, stocks, scopes and sights — allowed on Amazon, but exporting them is judged civilian or military case by case); ' +
  'adult (sexual wellness items); ' +
  'brand-ip (a famous brand own product, licensed characters, artwork or written content someone owns, a designer original an unbranded seller cannot copy); ' +
  'freight-sensitive (batteries or electrics, liquids pastes powders aerosols, magnetic items, food drugs supplements, discs); ' +
  'regulated (children products, food-contact items, medical devices, goods needing certification); ' +
  'other.\n' +
  'verdict "pass" (code "none"): an ordinary generic non-electric home, kitchen, garden, office, craft or pet product that any unbranded factory can make.\n' +
  'Avoid false alarms: glue gun, heat gun, spray gun, massage gun, caulk gun, "pistol grip" tool handles, "gun metal" color, ' +
  '"magazine holder / rack" for reading magazines, camera sling bag, arm sling, "Red Dot Design Award", bullet-shaped ice tray are NOT gun products. ' +
  'Small seller house brands (KAMANINA, FXW, Mardingtop, HEORLD) are not famous brands: treat them as generic. ' +
  'Only well-known brands count as brand-ip (for example Hallmark, Disney, Nike, Michael Kors, Kensington, Kipling, LEGO, Hydro Flask, Stanley, Titleist, IKEA, OXO, YETI, Sony, Logitech). ' +
  'A made-up name you do not recognize (Kolldenn, Fantasticlean, AUTOWN, Flylin, HEORLD) is a small seller house brand, NOT brand-ip: if you are not sure a name is famous, do not use brand-ip. ' +
  'An empty spray bottle or pump sprayer is a normal generic product. ' +
  'Magnetic hooks, magnetic door organizers and fridge magnets are normal goods, not freight-sensitive; a repair kit counts as freight-sensitive only when the title itself says glue, cement, adhesive, liquid or paste. ' +
  'Combat-sports and fitness training gear (a BJJ or jiu-jitsu grip trainer, resistance bands, boxing equipment) is not gun gear. ' +
  'A title that says "holster" is a gun holster even when it also mentions a car center console.\n' +
  // 2026-12-07 真跑暴露的 5 处不稳定：背胶密封条、缝纫针、卖家小牌子、"放某牌子杯子的架子"被误拦；定制刻字盒被放过
  'Self-adhesive backed foam strips and tapes (a weather seal strip "with strong adhesive") are normal goods even when the title says adhesive: only loose glue, cement or liquid counts as freight-sensitive. ' +
  'Sewing pins and craft needles in a hobby set are normal goods. ' +
  'Most invented names at the start of an Amazon title (Vtopmart, Letskiip, QQLe, Gardzen, TUNNY, Uniclife, Twinkltoast) are seller house brands, not brand-ip; brand-ip is only for brands a shopper knows outside Amazon (Nike, Disney, Hallmark, Michael Kors, Kensington, Skechers, Rev-A-Shelf, YouCopia, Amazon Basics). ' +
  'A rack or holder that merely holds a well-known cup or bottle (a cup rack for 40 oz tumblers, even when it names the tumbler brand) is a generic product: pass. Only an accessory made for one specific electronic device model (a label maker, a printer, a phone) is "check" with code other. ' +
  'Personalized, custom engraved, monogrammed or made-to-order products (a keepsake box engraved with a name, a custom acrylic sign) are not generic stock a seller buys from a factory: verdict "check", code other.\n' +
  'For every id write the "reason" FIRST, in Chinese (simplified Chinese, at most 20 Chinese characters), then the code, then the verdict.';
export const SELLER_LENS_REVIEW =
  'You are now the reviewer. Another Chinese cross-border seller gave a first verdict for each listing; your job is to re-examine every item with the same seller lens. ' +
  'Be adversarial in both directions: (a) a "pass" may hide something a Chinese seller would refuse — weapons, gun gear, self-defense devices, tobacco or vape, adult products, ' +
  'used or refurbished goods, a famous brand, licensed characters or content someone owns, freight-sensitive or regulated goods; ' +
  '(b) a "veto" or "check" may be a false alarm — an ordinary generic item Chinese sellers source every day (tool guns, racks for reading magazines, empty spray bottles, plain home storage). ' +
  'Give the FINAL code and verdict for every id. Set "changed" to true only when you overturn the first verdict.\n' +
  'For every id write the "reason" FIRST, in Chinese (simplified Chinese, at most 20 Chinese characters), then the code, then the verdict, then "changed".';
export function checkSense(row) {
  const code = squeeze(row?.code).toLowerCase();
  const verdict = squeeze(row?.verdict).toLowerCase();
  if (!SELLER_SENSE_CODES.includes(code)) return {error: `code 只能是 ${SELLER_SENSE_CODES.join(' / ')}`};
  if (!SELLER_SENSE_VERDICTS.includes(verdict)) return {error: 'verdict 只能是 pass / veto / check'};
  if (verdict === 'pass' && code !== 'none') return {error: 'pass 的 code 必须是 none'};
  if (verdict !== 'pass' && code === 'none') return {error: 'veto / check 的 code 不能是 none'};
  const reason = squeeze(row?.reason) || SELLER_SENSE_LABELS[code] || code;
  const changed = typeof row?.changed === 'boolean' ? row.changed : false;
  return {value: {code, verdict, reason: [...reason].slice(0, 40).join(''), changed}};
}
export const sellerSense = Object.freeze({
  name: 'seller-sense',
  version: 4,
  count: (input) => input?.items?.length ?? 0,
  build({items, review = false}) {
    const schema = review
      ? '{"items":[{"id":1,"reason":"枪套，涉枪周边","code":"gun-gear","verdict":"check","changed":true}]}'
      : '{"items":[{"id":1,"reason":"枪弹匣，平台禁售","code":"weapon","verdict":"veto"}]}';
    return [
      {role: 'system', content: review ? `${SELLER_LENS}\n${SELLER_LENS_REVIEW}` : SELLER_LENS},
      {
        role: 'user',
        content: `${JSON.stringify({items})}\nCodes: ${SELLER_SENSE_CODES.join(', ')}\nReturn one entry for every id. Output JSON only.\nSchema: ${schema}`,
      },
    ];
  },
  validate(output, input) {
    const firstById = new Map((input?.items ?? []).filter((it) => it?.first).map((it) => [String(it.id), it.first]));
    return validateById({
      output,
      outputKey: 'items',
      sources: input.items,
      check: (row) => {
        const verdict = checkSense(row);
        if (verdict.error) return verdict;
        // 复审：结论没变就不是改判（模型偶尔把 changed 一律写 true）
        const first = firstById.get(String(row?.id));
        const same = first && first.code === verdict.value.code && first.verdict === verdict.value.verdict;
        return {value: {...verdict.value, changed: verdict.value.changed && !same}};
      },
      // 没拿到结论的 = 没答的 + 丢了的一起算（调用方要拿它去补问）
      pack: (rows) => ({
        items: rows.map(stripIndex),
        untagged: input.items.map((it) => String(it.id)).filter((id) => !rows.some((r) => String(r.id) === id)),
      }),
    });
  },
});
export const sellerSenseInput = (rows, {first = null} = {}) => ({
  items: (Array.isArray(rows) ? rows : [])
    .filter((row) => squeeze(row?.title))
    .map((row, i) => {
      const out = {id: i + 1, title: squeeze(row.title)};
      const category = squeeze(row?.category);
      if (category) out.category = category;
      const brand = squeeze(row?.brand);
      if (brand) out.brand = brand;
      const prev = first ? (first.get?.(String(row?.id ?? '')) ?? first[String(row?.id ?? '')] ?? null) : null;
      if (prev) out.first = {code: prev.code, verdict: prev.verdict};
      return out;
    }),
});
export function sellerSenseVerdicts(res, input, ids) {
  const out = new Map();
  for (const item of res?.value?.items ?? []) {
    const id = String(ids[Number(item.id) - 1] ?? '');
    if (id) out.set(id, {code: item.code, verdict: item.verdict, reason: item.reason, changed: item.changed === true});
  }
  return out;
}
export const SAME_GOODS_LENS =
  'You are a Chinese cross-border e-commerce seller who buys generic products from factories on 1688 and sells on Amazon under your own label. ' +
  'You will get pairs of Amazon listing titles. For each pair decide whether the two titles are the SAME GOODS. ' +
  'SAME GOODS means a seller would source them from the same kind of 1688 listing and a buyer who wants one would accept the other. ' +
  'Ignore brand name, pack size, quantity, colour, size, material grade and small feature words. ' +
  'NOT the same goods when the product has a different form, a different way of mounting or carrying, a different use, or a different decorative theme, even if both sit in the same product category. ' +
  'Sharing a category word (hook, mat, organizer, basket, carrier, holder, rack) does not make two items the same goods. ' +
  'Rule of thumb: if the two titles could be the name of ONE 1688 listing, SAME; if a seller would need two different 1688 listings, DIFFERENT.\n' +
  'SAME: "Heavy Duty Over the Door Hooks, 6 hooks" and "Over the Door Hook Hanger, 5 hooks, no assembly" (both plain hooks hanging over a door); ' +
  '"Snuffle Mat for Small Dogs" and "Dog Snuffle Mat Pet Puzzle Toy"; "2 Pack Garden Hose Holder" and "Stainless Steel Garden Hose Holder"; ' +
  '"3 Pcs Stamp Punch Set" and "Postage Stamp Punch, 3 pack"; "Silicone Coffee Bar Mat 24x16" and "Coffee & Espresso Bar Mat"; ' +
  '"PU Leather Backseat Car Organizer with Tray" and "All-in-One Back Seat Car Organizer" (both hang on a car seat).\n' +
  'DIFFERENT (same category, different goods): "Highland Cow over The Door Hooks" and "Gamepad over the Door Hooks Towel Rack" and plain "Over Door Hooks" (different decorative themes); ' +
  '"Aluminum Hummingbird Wind Chimes" and "Dragonfly Garden Wind Chimes" (different theme; two hummingbird wind chimes are the SAME); ' +
  '"Hanging Self Watering Pots with Macrame Rope" and "Self Watering Planters 10 inch" (hanging pot vs floor pot); ' +
  '"Cat Carrier Bag, Soft Carrier" and "Cat Carrier Backpack" (carried by hand vs worn on the back); ' +
  '"Postage Stamp Punch" and "Craft Hole Punchers Set"; ' +
  '"Jiu Jitsu Grip Trainer Simulating Gi" and "Adjustable Forearm Grip Strength Trainer"; ' +
  '"3 Tier Hanging Fruit Basket" and "Wall Hanging Baskets, wall mounted"; ' +
  '"Over Door Hooks" and "Over the Door Clothes Hanger Rack" (hooks vs a rack that holds hangers); ' +
  '"Decorative Fake Books" and "Book Coasters" (decor vs coasters); "Book Coasters" and "Travertine Stone Coasters"; ' +
  '"Basketball Storage Basket Bins" and "Countertop Snack Organizer"; ' +
  '"Bearded Dragon Backpack Carrier" and "Bearded Dragon Sling Carrier Bag"; ' +
  '"Retractable Nurse Badge Reels, printed acrylic" and "Beadable Badge Reels Bulk" (finished product vs craft blank); ' +
  '"Color Coding Stickers" and "Do Not Inventory Shipping Stickers" (different use of the print); ' +
  '"Expandable Spice Rack Organizer" and "Solid Wood Spice Rack, 4 tier" (expandable shelf vs fixed wooden rack); ' +
  '"Boho Rope Hanging Basket, 3 tier" is the SAME as "Handwoven Rope Hanging Basket, 3-Tier".\n' +
  'When you are not sure, answer same=false (both items stay on the list; nobody loses a product by mistake).\n' +
  'For same=true also give "kind": a short product-type name (at most 4 words, English or Chinese).';
export function checkSame(row) {
  if (typeof row?.same !== 'boolean') return {error: 'same 只能是 true / false'};
  const kind = squeeze(row?.kind);
  return {value: {same: row.same, kind: row.same ? [...kind].slice(0, 40).join('') || '同一种货' : ''}};
}
export const sameGoods = Object.freeze({
  name: 'same-goods',
  version: 2,
  count: (input) => input?.pairs?.length ?? 0,
  build({pairs}) {
    const schema = '{"pairs":[{"id":1,"same":true,"kind":"over the door hook"}]}';
    return [
      {role: 'system', content: SAME_GOODS_LENS},
      {
        role: 'user',
        content: `${JSON.stringify({pairs})}\nReturn one entry for every id. Output JSON only.\nSchema: ${schema}`,
      },
    ];
  },
  validate(output, input) {
    return validateById({
      output,
      outputKey: 'pairs',
      sources: input.pairs,
      check: checkSame,
      // 没拿到结论的 = 没答的 + 丢了的一起算（调用方要拿它去补问）
      pack: (rows) => ({
        pairs: rows.map(stripIndex),
        untagged: input.pairs.map((p) => String(p.id)).filter((id) => !rows.some((r) => String(r.id) === id)),
      }),
    });
  },
});
export const sameGoodsInput = (pairs) => ({
  pairs: (Array.isArray(pairs) ? pairs : [])
    .filter((p) => squeeze(p?.a) && squeeze(p?.b))
    .map((p, i) => ({id: i + 1, a: squeeze(p.a), b: squeeze(p.b)})),
});
export const RIVAL_WORD_LENS =
  'You are a Chinese cross-border e-commerce seller. You get one Amazon listing (the lead) and, for each search word, the top titles Amazon returns for that word. ' +
  'For each word decide whether the word is ON TARGET for the lead. ON TARGET requires BOTH: a buyer who searches this word would accept the lead instead of what is shown, AND most of the shown results are the same kind of product as the lead. ' +
  'Same kind of product = same product type and same use, a buyer would accept one instead of the other. Style, colour, size, material, decorative theme, pack size, small features and the way it is mounted or attached (magnetic, over-the-door, adhesive, suction) do NOT matter here: ' +
  'a flower-shaped resin trinket box and a plain wooden trinket box are the same kind of product; a magnetic hanging door pocket organizer and an over-the-door hanging pocket organizer (even one sold to hold shoes) are the same kind of product. ' +
  'NOT on target when most of the shown results are a different product type that only shares a word or a theme with the lead, or when the word is used in another sense. Related or complementary products are NOT the same kind of product: a label or sticker is not a storage bin, a toy building set, a playset or a jigsaw-puzzle tray is not a plain parts sorting tray, a food gift basket is not a storage basket. ' +
  'Judge by the shown titles, not by the word alone. Count the shown results: if most of them are a different product type than the lead, answer onTarget=false even when one or two results match. Brand phrases at the start of the lead title do not matter. ' +
  'When the results are genuinely mixed between different names for the same product, answer onTarget=true (a wrong "off target" throws away the only competitor data the lead has).\n' +
  'ON TARGET: lead "Clear Ice Cube Maker 2.5 Inch, Sphere Ice Ball Molds", word "large ice cube molds", results are silicone ice cube trays and whiskey ice molds; ' +
  'lead "Decorative Book for Home Decor, Set of 4 Fake Books", word "decorative books for home decor", results are fake books and decorative books; ' +
  'lead "Backer Rod 1/4 Inch, EPDM Rubber Foam Caulk Saver", word "backer rod", results are foam backer rods of other sizes; ' +
  'lead "Autofiber [Mr. Everything] Premium Paintwork and Coating Towel", word "70/30 microfiber towels", results are microfiber detailing towels (brand phrase in the title does not matter); ' +
  'lead "Expandable Kitchen Sink Caddy, 304 Stainless Steel", word "sponge holder for kitchen sink", results are sink caddies and sponge holders (same use under another name); ' +
  'lead "Magnetic Hanging Door Organizer with Pockets", word "over the door shoe organizer", results are over-the-door hanging pocket organizers (same hanging pocket organizer; how it attaches and what it is sold to hold differ).\n' +
  'OFF TARGET: lead "Decorative Book for Home Decor, Set of 4 Fake Books", word "stockholm room decor", results are throw blankets and picture frames; ' +
  'lead "Backer Rod 1/4 Inch, EPDM Rubber Foam Caulk Saver", word "magic crack filler for concrete", results are liquid concrete crack fillers; ' +
  'lead "Basketball Storage Basket Bins with Handle", word "basketball gift basket", results are gift baskets; ' +
  'lead "Self-Adhesive Return Address Labels Roll", word "storage bin labels", results are mostly clear plastic storage bins with only one pack of labels (most results are bins, not labels); ' +
  'lead "Clear Plastic Bead Organizer Box, 24 Compartments", word "lego organizer", results are LEGO toy sets, character playsets and jigsaw puzzle trays (toys and puzzle trays are not a plain parts organizer).\n' +
  'reason: one short Chinese sentence of at most 30 characters saying why.';
export function checkRivalWord(row) {
  if (typeof row?.onTarget !== 'boolean') return {error: 'onTarget 必须是 true / false'};
  return {value: {onTarget: row.onTarget, reason: [...squeeze(row?.reason)].slice(0, 40).join('')}};
}
export const rivalWord = Object.freeze({
  name: 'rival-word',
  version: 2,
  count: (input) => input?.words?.length ?? 0,
  build({lead, words: wordList}) {
    const schema = '{"words":[{"id":1,"onTarget":true,"reason":"搜的都是硅胶冰格"}]}';
    return [
      {role: 'system', content: RIVAL_WORD_LENS},
      {
        role: 'user',
        content: `${JSON.stringify({lead, words: wordList})}\nReturn one entry for every id. Output JSON only.\nSchema: ${schema}`,
      },
    ];
  },
  validate(output, input) {
    return validateById({
      output,
      outputKey: 'words',
      sources: input.words,
      check: checkRivalWord,
      pack: (rows) => ({
        words: rows.map(stripIndex),
        untagged: input.words.map((w) => String(w.id)).filter((id) => !rows.some((r) => String(r.id) === id)),
      }),
    });
  },
});
export const rivalWordInput = (lead, wordList) => ({
  lead: squeeze(lead),
  words: (Array.isArray(wordList) ? wordList : [])
    .filter((w) => squeeze(w?.word))
    .map((w, i) => ({
      id: i + 1,
      word: squeeze(w.word),
      results: (Array.isArray(w.results) ? w.results : []).map(squeeze).filter(Boolean).slice(0, 8),
    })),
});
export const PATENT_RELEVANCE_VERDICTS = Object.freeze(['same', 'related', 'unrelated']);
export const patentRelevanceTask = Object.freeze({
  name: 'patent-relevance',
  version: 1,
  count: (input) => input?.hits?.length ?? 0,
  build({product, hits}) {
    return [
      {
        role: 'system',
        content:
          'You screen patent search hits by title for a seller who plans to sell the product. ' +
          'Each hit is a patent title returned by a keyword search; most are noise. ' +
          'Pick exactly one verdict per patent: ' +
          'same = the patent is about the same kind of product and could plausibly cover this product; ' +
          'related = same broad category but a different product (for example a coaster for compact discs vs a wooden drink coaster, or a cup vs a coaster); ' +
          'unrelated = a different product family or just a word coincidence. ' +
          'Judge only from the titles given. Do not guess legal status. ' +
          'reason: one short Chinese sentence of at most 30 characters saying why. ' +
          'Return one entry for every id, in the same order. Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({product, hits}) + '\nSchema: {"items":[{"id":1,"verdict":"unrelated","reason":"..."}]}',
      },
    ];
  },
  validate(output, input) {
    return validateById({
      output,
      outputKey: 'items',
      sources: input.hits,
      check: (row) => {
        const verdict = String(row?.verdict ?? '').toLowerCase();
        const reason = squeeze(row?.reason);
        if (!PATENT_RELEVANCE_VERDICTS.includes(verdict))
          return {error: `verdict 只能是 ${PATENT_RELEVANCE_VERDICTS.join(' / ')}`};
        if (!reason || [...reason].length > 30) return {error: 'reason 必须是 1 到 30 字'};
        return {value: {verdict, reason}};
      },
      pack: (rows, untagged) => ({items: rows.map(stripIndex), untagged}),
    });
  },
});
