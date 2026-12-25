// pack-unit.mjs — 一组/一包到底几件，以及"单件价 × 件数 = 一组成本"的口径。
//
// 关键口径（洗衣篮实例）：
//   - 1688 报的是单件价（大篮 20 元、小篮 14 元），亚马逊 listing 卖的是"一大一小"一组；
//   - 商品属性里写的是 "Number of Pieces: 2"，而旧代码只认 "Number of Items / Unit Count"，
//     于是每包件数按 1 算，采购成本少算一半、毛利虚高一倍；
//   - 反过来，若 1688 报价本身是"一组"的价，再乘件数就又重复算了。
// 所以件数和报价口径必须分开标：itemsPerPackage 来自商品属性/标题，quoteBasis 来自报价本身。
// 优先级：Number of Packs > Number of Pieces > Number of Items > Unit Count。
// 实测洗衣篮：Number of Items=1、Unit Count=1 Count，但 Number of Packs=2、Number of Pieces=2
// （一大一小为一组）。按字段顺序取第一个会拿到 1，把一组两件算成一件。
const COUNT_ATTR_PRIORITY = [
  /^number\s*of\s*packs?$/i,
  /^number\s*of\s*pieces?$/i,
  /^number\s*of\s*items?$/i,
  /^pieces?\s*per\s*(unit|pack)$/i,
  /^package\s*quantity$/i,
  /^unit\s*count$/i,
  /^count$/i,
];
const TITLE_PATTERNS = [/\b(\d+)\s*[- ]?\s*(?:pack|pcs|pieces?|count|ct)\b/i, /\bset\s+of\s+(\d+)\b/i, /(\d+)\s*件套/];

const round4 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null);

/** 属性对（[{name,value}] 或对象）→ 一组件数 */
export function itemsPerPackageFrom({attributes = null, title = '', explicit = null} = {}) {
  const warnings = [];
  const explicitN = Number(explicit);
  if (Number.isFinite(explicitN) && explicitN > 0) {
    return {
      itemsPerPackage: Math.floor(explicitN),
      source: 'explicit',
      basis: `调用方指定 ${explicitN} 件/组`,
      raw: null,
      warnings,
    };
  }

  let pairs = [];
  if (Array.isArray(attributes)) pairs = attributes;
  else if (attributes && typeof attributes === 'object')
    pairs = Object.entries(attributes).map(([name, value]) => ({name, value}));
  const candidates = [];
  const seen = new Set();
  for (const p of pairs) {
    const name = String(p?.name ?? '').trim();
    const prio = COUNT_ATTR_PRIORITY.findIndex((re) => re.test(name));
    if (prio < 0) continue;
    const n = Number(String(p.value ?? '').replace(/[^\d.]/g, ''));
    if (!Number.isFinite(n) || n < 1) continue;
    // product_info 与 property 会有同名字段，去重后再判冲突，少刷警告
    const key = `${name.toLowerCase()}|${Math.floor(n)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({name, value: p.value, n: Math.floor(n), prio});
  }
  if (candidates.length) {
    candidates.sort((a, b) => a.prio - b.prio);
    const pick = candidates[0];
    const distinct = [...new Set(candidates.map((c) => c.n))];
    if (distinct.length > 1) {
      warnings.push(
        `件数字段冲突：${candidates.map((c) => `${c.name}=${c.n}`).join('、')}；取优先级最高的「${pick.name}=${pick.n}」，需实物确认`,
      );
    }
    return {
      itemsPerPackage: pick.n,
      source: 'attribute',
      basis: `商品属性「${pick.name} = ${pick.value}」${
        distinct.length > 1
          ? `（与 ${candidates
              .filter((c) => c !== pick)
              .map((c) => `${c.name}=${c.n}`)
              .join('、')} 冲突）`
          : ''
      }`,
      raw: {name: pick.name, value: pick.value},
      conflicts: distinct.length > 1 ? candidates.map(({name, n}) => ({name, n})) : [],
      warnings,
    };
  }

  for (const re of TITLE_PATTERNS) {
    const m = String(title ?? '').match(re);
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 1) {
      warnings.push('件数是从标题猜的，需用商品属性或实物确认');
      return {itemsPerPackage: Math.floor(n), source: 'title', basis: `标题「${m[0]}」`, raw: null, warnings};
    }
  }

  warnings.push('没找到每包件数：按 1 件算（多件装会低算采购成本，需人工确认）');
  return {itemsPerPackage: 1, source: 'assumed', basis: '未找到件数，按 1 件/组', raw: null, warnings};
}

/**
 * 把报价换算成"一组"的成本。
 * @param {object} p
 * @param {number} p.unitPrice 报价单价
 * @param {number} p.itemsPerPackage 一组件数
 * @param {'piece'|'package'} [p.quoteBasis='piece'] 报价是单件价还是一组价
 * @param {string} [p.currency]
 */
export function packageCost({unitPrice, itemsPerPackage, quoteBasis = 'piece', currency = 'CNY'} = {}) {
  const unit = Number(unitPrice);
  const n = Number(itemsPerPackage);
  if (!Number.isFinite(unit) || unit <= 0)
    return {ok: false, missing: ['unitPrice'], packagePrice: null, perPiecePrice: null};
  if (!Number.isFinite(n) || n <= 0)
    return {ok: false, missing: ['itemsPerPackage'], packagePrice: null, perPiecePrice: null};
  if (quoteBasis === 'package') {
    return {
      ok: true,
      quoteBasis,
      itemsPerPackage: Math.floor(n),
      packagePrice: round4(unit),
      perPiecePrice: round4(unit / n),
      currency,
      basis: `报价本身就是一组 ${unit} ${currency}，不再乘件数`,
      missing: [],
    };
  }
  return {
    ok: true,
    quoteBasis: 'piece',
    itemsPerPackage: Math.floor(n),
    packagePrice: round4(unit * n),
    perPiecePrice: round4(unit),
    currency,
    basis: `单件 ${unit} ${currency} × ${n} 件/组`,
    missing: [],
  };
}
