// vertical.test.mjs — 老运营选题的纯函数：自动推垂类、分主力/试款/观察。
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTrialPlan, clusterByKeyword, pickVertical, scoreCluster} from '../programs/select/vertical.mjs';

const market = (id, name, direction, over = {}) => ({
  id,
  name,
  direction,
  rec: {
    id,
    name,
    direction,
    demand: {avgPrice: over.price ?? 25, monthlySalesVolume: over.sales ?? 200000},
    competition: {
      top3ProductShare: over.top3 ?? 30,
      amazonOwnedShare: over.owned ?? 5,
      reviewHeadroomPct: over.headroom ?? 30,
    },
    quality: {returnRate: over.returnRate ?? 5},
    seasonal: over.seasonal ?? false,
  },
});

test('聚类：共用核心词才归一族，泛词不算', () => {
  const clusters = clusterByKeyword([
    market('1', 'Shower Caddies', 'shower caddy'),
    market('2', 'Shower Shelves', 'shower caddy'),
    market('3', 'Garlic Presses', 'kitchen gadget'),
    market('4', 'Storage Boxes & Organizers', 'storage organizer'),
    market('5', 'Bathroom Shelves', 'shower caddy'),
  ]);
  const keys = clusters.map((c) => c.key);
  assert.ok(keys.includes('shower'), '淋浴架/淋浴搁板/浴室搁板归一族');
  assert.ok(!clusters.some((c) => c.markets.length === 1), '单类目不成族');
  const shower = clusters.find((c) => c.key === 'shower');
  assert.equal(shower.markets.length, 3);
});

test('打分：需求/竞争/余量/价格带/全年款 都有贡献，类目不够就判不成立', () => {
  const good = scoreCluster(
    {
      markets: [
        market('1', 'Shower Caddies', 'shower caddy'),
        market('2', 'Shower Shelves', 'shower caddy'),
        market('3', 'Bathroom Shelves', 'shower caddy'),
        market('4', 'Shower Curtains', 'shower caddy'),
        market('5', 'Shower Organizers', 'shower caddy'),
        market('6', 'Shower Hooks', 'shower caddy'),
      ],
    },
    {minCategories: 6},
  );
  assert.equal(good.ok, true);
  assert.ok(good.score > 0.3, '六个类目、价格带正常，分数应过门槛');
  assert.match(good.reasons.join('；'), /类目均价中位/);

  const narrow = scoreCluster({markets: [market('1', 'Shower Caddies', 'shower caddy')]}, {minCategories: 6});
  assert.equal(narrow.ok, false);
  assert.match(narrow.reasons.join('；'), /撑不起一批/);

  const seasonal = scoreCluster(
    {
      markets: Array.from({length: 6}, (_, i) =>
        market(String(i), `Shower Item ${i}`, 'shower caddy', {seasonal: true}),
      ),
    },
    {minCategories: 6},
  );
  assert.ok(seasonal.parts.season === 0, '全是季节款时 season 分为 0');
  assert.ok(seasonal.score < good.score);
});

test('自动选垂类：分数最高的胜出，并给出前 3 与理由；都不够就明说', () => {
  const markets = [
    ...Array.from({length: 6}, (_, i) =>
      market(`s${i}`, `Shower Item ${i}`, 'shower caddy', {sales: 400000, top3: 15, owned: 2, headroom: 45}),
    ),
    ...Array.from({length: 6}, (_, i) =>
      market(`g${i}`, `Garlic Item ${i}`, 'garlic', {sales: 60000, top3: 60, owned: 20, headroom: 10}),
    ),
  ];
  const picked = pickVertical(markets, {minCategories: 6});
  assert.equal(picked.ok, true);
  assert.equal(picked.best.key, 'shower', '需求高、竞争分散的一族胜出');
  assert.equal(picked.ranked.length, 2, '两个族都够 6 个类目时都进候选');
  assert.ok(picked.best.score > picked.ranked[1].score);
  assert.ok(picked.best.ids.length >= 6);

  const none = pickVertical([market('1', 'A', 'a'), market('2', 'B', 'b')], {minCategories: 6});
  assert.equal(none.ok, false);
  assert.match(none.note, /凑够/);
});

const cand = (id, gap, capital, ready = true) => ({
  id,
  trial: {ready},
  econ: {status: 'ok', landedCost: 5, marginPct: 40, gapPt: gap},
  capital: {cashRequiredUsd: capital},
});

test('分档：余量≥15 主力、10–15 试款、其余观察；首单超上限的不进主力', () => {
  const plan = buildTrialPlan(
    [cand('A', 22, 200), cand('B', 12, 250), cand('C', 8, 100), cand('D', 30, 900), cand('E', 5, 100, false)],
    {capitalCapUsd: 500, mainGap: 15, trialGap: 10, target: 4},
  );
  assert.deepEqual(
    plan.main.map((x) => x.id),
    ['A'],
  );
  assert.deepEqual(
    plan.trial.map((x) => x.id),
    ['B'],
  );
  assert.deepEqual(plan.watch.map((x) => x.id).sort(), ['C', 'D']);
  assert.ok(!plan.watch.some((x) => x.id === 'E'), '没到试水线的品连分档都不进（单列"没进试水"）');
  assert.ok(plan.watch.find((x) => x.id === 'D').planReason.includes('超过上限'));
  assert.equal(plan.shortfall, 2, '目标 4 个，只凑到 2 个');
  assert.match(plan.note, /不拿观察档凑数/);
});

test('分档：够格时 shortfall 为 0', () => {
  const plan = buildTrialPlan([cand('A', 20, 100), cand('B', 16, 100)], {target: 2});
  assert.equal(plan.shortfall, 0);
  assert.equal(plan.note, null);
});

test('类目名 → 榜词：去掉平台腔，取前 3 个词（隐赚榜 search_name 要买家说法）', async () => {
  const {boardWordForCategory} = await import('../programs/select/vertical.mjs');
  assert.equal(boardWordForCategory('Bed Pillows & Positioners'), 'bed pillows');
  assert.equal(boardWordForCategory('Bathroom Storage & Organization'), 'bathroom storage');
  assert.equal(boardWordForCategory('Storage Baskets, Bins & Containers'), 'storage baskets');
  assert.equal(boardWordForCategory('Holiday Décor Storage'), 'holiday decor');
  assert.equal(boardWordForCategory(''), null);
});
