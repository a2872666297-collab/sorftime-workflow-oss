// knowledge-data-caliber.test.mjs — 接口口径速查（全程离线：只读常量、纯函数和源码，不发请求）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import {
  DATA_CALIBER_AS_OF,
  NO_SUCH_DATA,
  NOT_SUMMABLE,
  SALES_WINDOWS,
  SENTINELS,
  SHARED_FIELDS,
  caliberCaveats,
  dataCaliberAudit,
  normalizeSentinel,
  salesCaliberOf,
  starOf,
  summableByMonth,
} from '../knowledge/data-caliber.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';

test('口径表自检：结构完整、平台名不自造、哨兵规则都有出处', () => {
  const a = dataCaliberAudit();
  assert.ok(a.ok, a.problems.join('；'));
  assert.equal(a.asOf, DATA_CALIBER_AS_OF);
  assert.ok(SENTINELS.length >= 5, '六个平台里至少覆盖五个');
  assert.ok(NOT_SUMMABLE.length >= 1 && SHARED_FIELDS.length >= 1 && NO_SUCH_DATA.length >= 3);
});

// 这条是本次改造的起因：tiktok/market.mjs 的类目均分原先直接 num(row.avg_star)，
// 无评分类目显示"平均 0 分"。评分直接进品级硬线（低于 4.0 不做），漏一个哨兵就误杀一批新品。
test('评分哨兵：0 分一律读成"缺"，不是"0 星"', () => {
  assert.equal(starOf('tiktok', 0), null);
  assert.equal(starOf('walmart', 0), null);
  assert.equal(starOf('shopee', 0), null);
  assert.equal(starOf('temu', 0), null);
  assert.equal(starOf('amazon', 0), null);
  assert.equal(starOf('ali1688', 0), null);
  // 真实评分要原样留着
  assert.equal(starOf('tiktok', 4.6), 4.6);
  assert.equal(starOf('amazon', 5), 5);
  // 没采到就是 null，不给 0
  assert.equal(starOf('tiktok', null), null);
  assert.equal(starOf('tiktok', undefined), null);
  // 负数不是评分，也不许当 0 分
  assert.equal(starOf('tiktok', -1), null);
});

test('哨兵归一化：把"这个 0 是什么意思"一起返回，调用方不用自己去翻文档', () => {
  const r = normalizeSentinel('tiktok', 'star', 0);
  assert.equal(r.value, null);
  assert.equal(r.wasSentinel, true);
  assert.match(r.note, /还没有评价/);

  const ok = normalizeSentinel('tiktok', 'star', 4.5);
  assert.equal(ok.value, 4.5);
  assert.equal(ok.wasSentinel, false);
  assert.equal(ok.note, null);

  // 不在表里的字段照常返回：本文件只处理登记过的哨兵，不猜
  const other = normalizeSentinel('tiktok', 'review_count', 0);
  assert.equal(other.value, 0, '评论数 0 是真实的 0（新品），不能当哨兵');
  assert.equal(other.wasSentinel, false);
});

test('月销口径：每个平台都有说法，且写清"能不能跨平台比"', () => {
  for (const platform of Object.keys(SALES_WINDOWS)) {
    assert.ok(salesCaliberOf(platform), `${platform} 缺月销口径`);
  }
  assert.equal(salesCaliberOf('不存在'), null);
  assert.match(salesCaliberOf('shopee'), /滚动/);
  assert.match(salesCaliberOf('mercado'), /不是月销/);
  assert.match(salesCaliberOf('amazon'), /T-2/);
});

test('滚动值不许按月相加：Shopee 的 30 天滚动序列要给出替代算法', () => {
  const r = summableByMonth('shopee', 'sale_count_trend');
  assert.equal(r.ok, false);
  assert.equal(r.rollingLookbackDays, 30);
  assert.match(r.why, /重叠/);
  assert.match(r.doInstead, /累计销量.*最后一个点/);

  // 正常的按月量照旧可以相加
  assert.equal(summableByMonth('amazon', 'monthly_sales_volume').ok, true);
  assert.equal(summableByMonth('shopee', 'sales_count').ok, true);
});

test('口径提醒：同一个数被当三个指标、平台根本没这个口子，都要写进结论', () => {
  const shared = caliberCaveats('amazon', ['competition.top3_product_sales_share']);
  assert.ok(
    shared.some((s) => /同一个数/.test(s)),
    'Top3 三项份额同值必须提醒',
  );

  const noData = caliberCaveats('tiktok', ['keyword.searchVolume']);
  assert.ok(
    noData.some((s) => /关键词搜索量/.test(s)),
    'TikTok 没有关键词口径，不许拿亚马逊数字顶上',
  );

  // 常规字段也要带月销口径，避免"两个平台月销放一张表比"
  assert.ok(caliberCaveats('walmart', []).some((s) => /Top-100/.test(s)));
});

// 防漂移：改了 adapter 又把哨兵忘了，这里会响。
// 2026-11-27 修完是 0 处；将来谁加个新平台直接 num(star) 就会被这条测试拦下。
test('平台 adapter 不许再裸读评分类字段（一律走 starOf）', () => {
  const root = join(repoRoot, 'selection-engine/platforms');
  const bad = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        walk(p);
        continue;
      }
      if (!name.endsWith('.mjs')) continue;
      const src = readFileSync(p, 'utf8');
      src.split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\*)/.test(line)) return; // 注释里提到不算
        // star: num(...) / avgStar: num(...) / star: p.ratings 这类裸读
        if (
          /\b(star|avgStar)\s*:\s*(num|int|pctPoints)\(/.test(line) ||
          /\b(star|avgStar)\s*:\s*[a-zA-Z_$][\w$]*\.(star|ratings|score)\b/.test(line)
        ) {
          bad.push(`${relative(repoRoot, p)}:${i + 1} ${line.trim()}`);
        }
      });
    }
  };
  walk(root);
  assert.deepEqual(bad, [], `这些地方没走 starOf，哨兵值 0 会变成"0 星"：\n${bad.join('\n')}`);
});
