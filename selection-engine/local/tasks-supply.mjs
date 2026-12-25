// tasks-supply.mjs — 从 local/tasks.mjs 拆出的本地任务定义（2026-12-25 模块规模治理；公开出口由 tasks.mjs 再导出）

import {squeeze, stripIndex, validateById} from './tasks-helpers.mjs';

export const htsHeadings = Object.freeze({
  name: 'hts-headings',
  version: 1,
  count: () => 1,
  build({title = '', category = '', keyword = ''}) {
    return [
      {
        role: 'system',
        content:
          'You are a US HTSUS customs classification helper. ' +
          'Given an e-commerce product title, category, and keyword, propose 1 to 2 most likely 4-digit US HTS headings (chapters 01-97, e.g. "7323", "3924", "9506", "8210", "4419", "6307"). ' +
          'Apply US HTS GRI 1: focus on the primary material and essential function of the product itself. ' +
          'Scissors and shears (including kitchen scissors) belong to heading 8213, not the knives heading 8211. ' +
          'Never output chapter 98 or 99 special provisions. ' +
          'Write a short Chinese reason FIRST (at most 50 characters), then headings. Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({title: squeeze(title), category: squeeze(category), keyword: squeeze(keyword)}) +
          '\nSchema: {"reason":"一句中文说明归类思路","headings":["7323"]}',
      },
    ];
  },
  validate(output) {
    const reason = squeeze(output?.reason);
    if (!reason || [...reason].length > 80) return {ok: false, errors: ['reason 必须是 1 到 80 字']};
    const raw = Array.isArray(output?.headings) ? output.headings : [];
    const seen = new Set();
    const headings = [];
    const dropped = [];
    for (const item of raw) {
      const d = String(item ?? '').replace(/[^0-9]/g, '');
      const code = d.length >= 4 ? d.slice(0, 4) : '';
      const chapter = code ? Number(code.slice(0, 2)) : 0;
      if (!code || chapter < 1 || chapter > 97) {
        dropped.push({item: String(item ?? ''), reason: '必须是 01–97 章的 4 位数字品目'});
        continue;
      }
      if (seen.has(code)) continue;
      seen.add(code);
      headings.push(code);
      if (headings.length >= 2) break;
    }
    if (!headings.length) return {ok: false, errors: ['headings 必须包含 1 到 2 个 01–97 章的 4 位品目']};
    return {ok: true, value: {headings, reason}, dropped};
  },
});

export const htsPick = Object.freeze({
  name: 'hts-pick',
  version: 1,
  numCtx: 24576,
  count: (input) => input?.candidates?.length ?? 0,
  build({product, headings, candidates}) {
    return [
      {
        role: 'system',
        content:
          'You select the single best-matching official US HTS 8-digit subheading id from the provided candidates for an e-commerce product. ' +
          'Match BOTH material and function/capacity carefully (convert oz to liters when needed: 32oz = 0.95L). ' +
          'Under US HTS rules, when a heading covers the product by material/function but no specific subheading names it explicitly, ' +
          'pick the residual "Other" (catch-all) subheading under the right material/group rather than returning null. ' +
          'Return id: null ONLY if none of the provided headings genuinely fit the product at all. ' +
          'Choose ONLY an integer id from candidates (or null). Never invent an id. ' +
          'Write a short Chinese reason FIRST (at most 40 characters), then id. Output JSON only.',
      },
      {
        role: 'user',
        content: JSON.stringify({product, headings, candidates}) + '\nSchema: {"reason":"一句中文说明归类依据","id":1}',
      },
    ];
  },
  validate(output, input) {
    const reason = squeeze(output?.reason);
    if (!reason || [...reason].length > 60) return {ok: false, errors: ['reason 必须是 1 到 60 字']};
    const id = output?.id;
    if (id === null) return {ok: true, value: {id: null, hts: null, reason}, dropped: []};
    if (!Number.isInteger(id)) return {ok: false, errors: ['id 必须是 candidates 里的整数或 null']};
    const hit = (input?.candidates ?? []).find((c) => c.id === id);
    if (!hit) return {ok: false, errors: [`id ${id} 不在输入 candidates 里`]};
    return {ok: true, value: {id, hts: hit.hts, reason}, dropped: []};
  },
});

export const supplyQuery = Object.freeze({
  name: 'supply-query',
  version: 1,
  count: () => 1,
  build({title = '', category = '', keyword = ''}) {
    return [
      {
        role: 'system',
        content:
          'You convert an English e-commerce product title into 1 to 2 concise Simplified Chinese factory search keywords for 1688.com. ' +
          'Query 1 MUST be the core product noun (3-10 Chinese characters, broad enough to return real wholesale factories). Include material ONLY when the material is essential to the main body (e.g. "Wooden Cat Yarn Bowl" -> "木质毛线碗", "Natural Black Marble Coasters" -> "大理石杯垫", "Stainless Steel Corner Shower Caddy" -> "不锈钢淋浴置物架"); omit minor strap/trim materials (e.g. "Heavy Duty Pull Up Assistance Bands with Fabric Feet Rest" -> "引体向上助力带", "Soft-Sided Collapsible Cat Carrier" -> "折叠猫包"). ' +
          'Optional Query 2 can add a distinctive shape/feature if helpful (e.g. "猫咪木质毛线碗"). ' +
          'NEVER include brand names, sizes, pack counts, English words, or marketing fluff like 跨境/亚马逊/爆款/厂家/批发/现货/礼品/包邮/新款. ' +
          'Write a short Chinese reason FIRST (at most 40 characters), then queries. Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({title: squeeze(title), category: squeeze(category), keyword: squeeze(keyword)}) +
          '\nSchema: {"reason":"一句中文说明核心品类与材质","queries":["木质毛线碗","猫咪木质毛线碗"]}',
      },
    ];
  },
  validate(output) {
    const reason = squeeze(output?.reason);
    if (!reason || [...reason].length > 80) return {ok: false, errors: ['reason 必须是 1 到 80 字']};
    // 模型偶尔把 queries 写成一个字符串（"杯垫" 或 "杯垫、杯垫套装"）：按分隔符拆开照样收，
    // 免得因为 JSON 形状小偏差整条中文搜词判失败、退回英文标题硬搜（2026-12-18 真跑踩到 3 次重试全败）。
    // 若是整个数组被写成字符串（'["杯垫"]'），先按 JSON 解；解不了就当没给，不许把带括号引号的原文当搜词。
    let raw = Array.isArray(output?.queries) ? output.queries : [];
    if (typeof output?.queries === 'string') {
      const s = output.queries.trim();
      if (s.startsWith('[')) {
        try {
          const parsed = JSON.parse(s);
          raw = Array.isArray(parsed) ? parsed : [];
        } catch {
          raw = [];
        }
      } else {
        raw = s.split(/[、,，;；/\r\n]+/);
      }
    }
    const seen = new Set();
    const queries = [];
    const dropped = [];
    for (const item of raw) {
      const q = squeeze(item);
      const cnCount = (q.match(/[\u4e00-\u9fff]/g) ?? []).length;
      if (!q || cnCount < 2 || [...q].length > 20 || /[[\]{}"']/.test(q)) {
        dropped.push({
          item: String(item ?? ''),
          reason: '必须是含至少 2 个汉字、长度 ≤20 字的中文搜词（不含括号/引号）',
        });
        continue;
      }
      if (seen.has(q)) continue;
      seen.add(q);
      queries.push(q);
      if (queries.length >= 2) break;
    }
    if (!queries.length) return {ok: false, errors: ['queries 必须包含 1 到 2 个中文搜词']};
    return {ok: true, value: {queries, reason}, dropped};
  },
});

export const supplyScreen = Object.freeze({
  name: 'supply-screen',
  version: 1,
  count: (input) => input?.offers?.length ?? 0,
  build({product = '', category = '', offers = []}) {
    return [
      {
        role: 'system',
        content:
          'You screen Chinese 1688 wholesale offer titles against a target English Amazon product BEFORE requesting prices. ' +
          'For each offer, set same=true ONLY when BOTH the product type/function AND the core material/form match the target product ' +
          '(minor differences in shape/motif, lid, color, or small accessory count are fine for cost benchmarking: e.g. target "Wooden Cat Yarn Bowl" vs "圆形木质毛线碗" -> same=true). ' +
          'Set same=false if it is a DIFFERENT product type (e.g. pet food bowl / cat tree / yarn winder / pom-pom maker vs yarn bowl), ' +
          'a DIFFERENT core material (e.g. plastic or ceramic or 3D-printed bowl vs wooden bowl), a single spare part, or an unrelated bundle. ' +
          'Write a short Chinese reason FIRST (at most 28 characters) stating what matches or differs, then same (true or false). ' +
          'Return one entry for every id. Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({product: squeeze(product), category: squeeze(category), offers}) +
          '\nSchema: {"items":[{"id":1,"reason":"塑料宠物猫食盆，用途材质均不符","same":false}]}',
      },
    ];
  },
  validate(output, input) {
    return validateById({
      output,
      outputKey: 'items',
      sources: input.offers,
      check: (row) => {
        const same = row?.same;
        const reason = squeeze(row?.reason);
        if (typeof same !== 'boolean') return {error: 'same 必须是 true / false'};
        if (!reason || [...reason].length > 40) return {error: 'reason 必须是 1 到 40 字'};
        return {value: {same, reason}};
      },
      pack: (rows, untagged) => ({items: rows.map(stripIndex), untagged}),
    });
  },
});

export const supplyScreenInput = (product, offers, {category = ''} = {}) => ({
  product: squeeze(product),
  category: squeeze(category),
  offers: (Array.isArray(offers) ? offers : [])
    .map((o, i) => ({
      id: i + 1,
      title: squeeze(o?.title ?? ''),
      ...(Number.isFinite(Number(o?.listedPrice)) && Number(o.listedPrice) > 0
        ? {priceCny: Number(o.listedPrice)}
        : {}),
    }))
    .filter((x) => x.title),
});

export function partitionSupplyOffers(res, offers, input) {
  const byId = new Map((res?.value?.items ?? []).map((it) => [String(it.id), it]));
  const matched = [];
  const rejected = [];
  const list = Array.isArray(offers) ? offers : [];
  const sentIds = new Set((input?.offers ?? []).map((o) => String(o.id)));
  for (let i = 0; i < list.length; i++) {
    const id = String(i + 1);
    const cand = list[i];
    if (!sentIds.has(id)) {
      rejected.push({...cand, matchReason: '无有效中文标题'});
      continue;
    }
    const verdict = byId.get(id);
    if (verdict?.same === true) {
      matched.push({...cand, matchReason: verdict.reason});
    } else {
      rejected.push({...cand, matchReason: verdict?.reason ?? '本地模型未判定为同款'});
    }
  }
  return {matched, rejected, judged: byId.size};
}
