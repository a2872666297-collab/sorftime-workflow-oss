// methodology.test.mjs — 方法论固化闸（2026-12-01）
//
// 这一批测试的任务只有一个：**让"代码偷偷偏离方法论"这件事在 CI 里红掉**。
// 2026-12-01 一天改了 8 次判据、跑了 6 轮真数据，每次都"测试全绿但结论不成立"，
// 因为测试只钉了代码行为，没钉"这些行为是不是方法论里写过的"。
//
// 钉三条：
//   ① 预设里出现的每条阈值，都必须挂在 knowledge/methodology.mjs 的某个阶段上（不许有编外阈值）；
//   ② 方法论要求的每个 caps，必须是适配器契约里认识的键（不许要求拿不到的数据）；
//   ③ 阶段顺序固定，报告与流程按这个顺序走（先类目、再细分市场、再单品、再供应链、再风险、再资金）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {METHODOLOGY, allGateKeys, stagesRequiringCap, GATE_KIND} from '../knowledge/methodology.mjs';
import {CAP_NAMES} from '../programs/select/adapter.mjs';
import {NARROW} from '../programs/select/rules.mjs';
import {SELECT_PRESETS} from '../programs/select/presets.mjs';

const productKeys = Object.keys(NARROW.product);
const marketKeys = Object.keys(NARROW.market);

test('方法论：阶段顺序就是"先类目→细分市场→单品→供应链→风险→资金"', () => {
  assert.deepEqual(
    METHODOLOGY.map((s) => s.id),
    [1, 2, 3, 4, 5, 6],
  );
  assert.deepEqual(
    METHODOLOGY.map((s) => s.name),
    ['类目筛选', '细分市场分析', '单品筛选', '供应链与成本', '差异化与风险', '资金与节奏'],
  );
  for (const s of METHODOLOGY) {
    assert.ok(s.question && s.question.length > 6, `第 ${s.id} 阶段要写清问的是什么`);
    assert.ok(Array.isArray(s.gates) && s.gates.length, `第 ${s.id} 阶段没有任何判据`);
  }
});

test('不允许编外阈值：NARROW 里的每个键都能在方法论里找到归属', () => {
  const gates = new Set(allGateKeys());
  const orphans = [
    ...productKeys.filter((k) => !gates.has(`product.${k}`)),
    ...marketKeys.filter((k) => !gates.has(`market.${k}`)),
  ];
  assert.deepEqual(orphans, [], `这些阈值没挂在任何阶段上，等于"拍了一个数却说不出属于哪一步"：${orphans.join('、')}`);
});

test('预设只能收窄方法论里的线，不能自造新判据', () => {
  const gates = new Set(allGateKeys());
  for (const [key, preset] of Object.entries(SELECT_PRESETS)) {
    for (const scope of ['product', 'market']) {
      for (const k of Object.keys(preset[scope] ?? {})) {
        assert.ok(
          gates.has(`${scope}.${k}`),
          `预设 ${key} 用了 ${scope}.${k}，但方法论里没有这一步——先改 knowledge/methodology.mjs，再改预设`,
        );
      }
    }
  }
});

test('方法论要求的证据，必须都是适配器契约里认识的能力', () => {
  for (const s of METHODOLOGY) {
    for (const cap of s.requiredCaps) {
      assert.ok(CAP_NAMES.includes(cap), `第 ${s.id} 阶段要求 ${cap}，但适配器契约里没有这个键（要求了也拿不到）`);
    }
  }
});

test('每条判据都要标"否决/参考"（出处字段已于 2026-12-03 移除，只留判据本体）', () => {
  for (const s of METHODOLOGY) {
    for (const g of s.gates) {
      assert.ok([GATE_KIND.VETO, GATE_KIND.REF].includes(g.kind), `${g.key} 没标判据性质`);
      assert.equal(g.source, undefined, `${g.key} 不该再挂 source`);
      assert.ok(String(g.label ?? '').length >= 2, `${g.key} 没写人话名字`);
    }
  }
});

test('能力→阶段的反查可用（报告要按阶段说"这一步缺什么"）', () => {
  assert.deepEqual(stagesRequiringCap('categoryTrend'), [1]);
  assert.deepEqual(stagesRequiringCap('supplyQuote'), [4]);
  assert.deepEqual(stagesRequiringCap('patent'), [5]);
  assert.deepEqual(stagesRequiringCap('keywordCpc'), [6]);
  assert.deepEqual(stagesRequiringCap('不存在的cap'), []);
});

test('平台顺序：Amazon 必须先看隐赚榜（品）再校验类目，其他平台类目优先（铁律 8）', async () => {
  const {stageOrder, STAGE_ORDER_BY_PLATFORM} = await import('../knowledge/methodology.mjs');
  assert.deepEqual(stageOrder('amazon'), [3, 1, 2, 4, 5, 6], '铁律 8：Amazon 不许先锁类目');
  assert.deepEqual(stageOrder('walmart'), [1, 2, 3, 4, 5, 6], '没有机会榜的平台按类目优先');
  assert.deepEqual(stageOrder('temu'), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(stageOrder('未知平台'), [1, 2, 3, 4, 5, 6]);
  // 顺序必须是六个数字的一个排列，不许漏阶段
  for (const list of Object.values(STAGE_ORDER_BY_PLATFORM)) assert.deepEqual([...list].sort(), [1, 2, 3, 4, 5, 6]);
});

test('每个平台都有自己的画像，不能拿亚马逊那套硬套', async () => {
  const {platformProfile} = await import('../knowledge/methodology.mjs');
  const {SELECT_PLATFORMS} = await import('../programs/select/adapters/index.mjs');
  for (const p of SELECT_PLATFORMS) {
    const prof = platformProfile(p);
    assert.ok(prof, `平台 ${p} 没有画像：套通用顺序就是把亚马逊那套硬搬过去`);
    assert.ok(String(prof.entry ?? '').length > 8, `${p} 要写清入口信号是什么`);
    assert.ok(Array.isArray(prof.must) && prof.must.length >= 3, `${p} 至少要写 3 条本地判据`);
    assert.equal(prof.source, undefined, `${p} 的画像不该再挂 source`);
    // 顺序必须是六个阶段的一个排列
    assert.deepEqual(
      [...prof.order].sort((a, b) => a - b),
      [1, 2, 3, 4, 5, 6],
      `${p} 的阶段顺序漏了阶段`,
    );
  }
  assert.equal(platformProfile('ali1688'), null, '供货平台不是需求平台，不套选品画像');
  assert.equal(platformProfile('unknown'), null);
});

test('平台画像说"拿不到"的判据，必须与适配器 caps 完全一致（方法论与代码不许各说各话）', async () => {
  const {PLATFORM_PROFILE} = await import('../knowledge/methodology.mjs');
  const {createSelectAdapter} = await import('../programs/select/adapters/index.mjs');
  const cases = [
    ['amazon', {}],
    ['walmart', {}],
    ['temu', {}],
    ['tiktok', {}],
    ['shopee', {site: 'SG'}],
  ];
  for (const [platform, opts] of cases) {
    const prof = PLATFORM_PROFILE[platform];
    const adapter = await createSelectAdapter(platform, {cacheRoot: 'tmp-offline', day: '2026-12-01', ...opts});
    for (const cap of prof.impossible) {
      assert.equal(
        adapter.caps?.[cap],
        false,
        `${platform}: 方法论说拿不到 ${cap}，但适配器声明的是 ${adapter.caps?.[cap]}`,
      );
    }
    // 反向：适配器声明 false 的核心能力，方法论也要写明拿不到（避免"没说不能"却其实不做）
    for (const cap of ['keywords', 'keywordCpc', 'productFacts']) {
      if (adapter.caps?.[cap] === false) {
        assert.ok(prof.impossible.includes(cap), `${platform}: 适配器声明 ${cap}=false，但方法论没写它拿不到`);
      }
    }
  }
});

test('分工：类目去留只用类目接口，隐赚指数只做发现（不许回到"用类目名当词拉隐赚榜"那套）', async () => {
  const stage1 = METHODOLOGY.find((s) => s.id === 1);
  const stage3 = METHODOLOGY.find((s) => s.id === 3);
  assert.equal(stage1.discoveryOnly, false, '类目筛选不许标成发现通道');
  assert.ok(
    !stage1.requiredCaps.includes('opportunityBoard'),
    '类目筛选不得依赖机会榜：隐赚指数没有类目参数，它判定不了类目去留',
  );
  assert.deepEqual(
    stage3.discoveryChannels,
    ['nodeSearch', 'index'],
    '单品筛选两条来源都要写明：按节点搜 + 隐赚榜发现',
  );
});
