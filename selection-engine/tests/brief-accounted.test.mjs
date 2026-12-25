// brief-accounted.test.mjs — 日报「算过账的品」一节的底线（2026-12-08 新增）
//
// 1. 数据只从本地读：扫 boardsRoot 下的 select-<名字>/select.json，0 积分、不发任何请求；
//    自检产物、读不了的文件、窗口外的轮次都不混进来。
// 2. 只收"账算成了"的行；毛利为负也算算成了（标"亏"、排在各表最后），没轮到算账的进"没算成"计数并写原因；
//    每行带假设标签（退货率来源 / 重量 / 履约费 / 广告费），一眼看出是估的。
// 3. 与利润看板（平台实测）物理分开：模型估的行绝不进 profit.main；按平台分组、币种不混；
//    没算过的平台写"本期没算过"，不补 0；自检认识这一节。
// 全部离线：夹具是手写的小 select.json（按真实落盘形状裁剪），不发请求、不碰仓库 out/。
import test from 'node:test';
import assert from 'node:assert';
import {mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {offlineEnv} from './_offline.mjs';

// 先指好离线落点再动态 import（budget.mjs 在模块加载时读环境变量定台账位置）
const tmp = offlineEnv();
const here = dirname(fileURLToPath(import.meta.url));
const {collectAccounted, buildAccountedSection, ACCOUNTED_WINDOW_DAYS, ACCOUNTED_HEADING} =
  await import('../programs/brief/accounted.mjs');
const {buildBrief, sanityIssues, nonFiniteNumbers} = await import('../programs/brief/report.mjs');
const {buildFlow} = await import('../programs/brief/flow.mjs');

const AS_OF = '2026-12-08';
const clean = (dir) => rmSync(dir, {recursive: true, force: true});
const readFixture = (name) =>
  JSON.parse(readFileSync(join(here, 'fixtures', 'brief-accounted', `${name}.json`), 'utf8'));

/** 平台 → 中文标签（与 loadPlatforms 出的一致；这里手写，避免测试依赖真实快照） */
const MOCK_ALL = [
  {platform: 'amazon', label: 'Amazon'},
  {platform: 'walmart', label: 'Walmart'},
  {platform: 'shopee', label: 'Shopee'},
  {platform: 'tiktok', label: 'TikTok Shop'},
  {platform: 'temu', label: 'Temu'},
  {platform: 'mercado', label: 'Mercado Libre（巴西）'},
  {platform: 'ali1688', label: '1688'},
  {platform: 'social', label: '社媒（Reddit / Quora）'},
];

/** 在临时目录里摆一套选品输出：三个真轮次（两币种）+ 窗口外 + 自检 + 读不了 + 非 select 目录 + 没进算账的空轮 */
function buildBoards({withExtras = true} = {}) {
  const root = mkdtempSync(join(tmp, 'boards-'));
  const put = (date, dir, obj) => {
    const d = join(root, date, dir);
    mkdirSync(d, {recursive: true});
    writeFileSync(join(d, 'select.json'), typeof obj === 'string' ? obj : JSON.stringify(obj));
  };
  put(AS_OF, 'select-walmart-blue-ocean', readFixture('walmart-blue-ocean'));
  put(AS_OF, 'select-amazon-white-label', readFixture('amazon-white-label'));
  put('2026-12-07', 'select-shopee-local', readFixture('shopee-local'));
  // 同平台第二个币种：造一个小轮次，验证"币种不混、分开各一张表"
  put(AS_OF, 'select-shopee-myr', {
    meta: {platform: 'shopee', preset: 'shopee-myr', currency: 'MYR', day: AS_OF, site: 'MY', selfcheck: false},
    candidates: [
      {
        id: 'MY2001',
        title: 'Under Sink Organizer Rack 2 Tier',
        market: 'Household Storage',
        price: 25,
        priceUsd: 5.8,
        returnRate: null,
        trial: {ready: true},
        decision: {verdict: '可做'},
        econ: {
          status: 'ok',
          marginPct: 8.4,
          grossProfit: 0.42,
          gapPt: null,
          adLabel: '不可判定',
          adCostPerOrder: null,
          costBasis: 'similar-estimate',
          missing: [],
          caveats: [
            '退货率按行业基准共识带上沿 6%（家居 常态 4–8%；行业口径，不是平台实测）',
            '重量按你给的假设 0.6kg 算（平台不回重量）：运费和履约费都随这个假设变',
          ],
        },
      },
    ],
    trialPlan: null,
  });
  if (withExtras) {
    // 窗口外（4 天前）：不该被扫到
    const old = readFixture('walmart-blue-ocean');
    old.meta = {...old.meta, day: '2026-12-04', preset: 'walmart-too-old'};
    put('2026-12-04', 'select-too-old', old);
    // 自检产物：跳过、单独计数
    put(AS_OF, 'select-selfcheck', {
      meta: {platform: 'amazon', preset: 'x', currency: 'USD', day: AS_OF, selfcheck: true},
      candidates: [],
    });
    // 坏文件：读不了，进 readErrors，不许崩
    put(AS_OF, 'select-broken', '{"meta": {"platform":');
    // 目录名不是 select- 开头：不是选品轮次，不扫
    put(AS_OF, 'not-a-select-dir', readFixture('walmart-blue-ocean'));
    // 没进算账的空轮（candidates 空）：轮次要被数到，别看起来像"没跑过"
    put(AS_OF, 'select-empty', {
      meta: {platform: 'tiktok', preset: 'tiktok-blue-ocean', currency: 'USD', day: AS_OF, selfcheck: false},
      candidates: [],
    });
  }
  return root;
}

// ---------------------------------------------------------------------------
// 1. 采集：窗口、自检、坏文件、非 select 目录
// ---------------------------------------------------------------------------
test('采集：只认窗口里的 select-<名字>/select.json，自检与读不了的分开记，窗口外不扫', () => {
  const boardsRoot = buildBoards();
  try {
    const c = collectAccounted({boardsRoot, asOf: AS_OF});
    assert.equal(ACCOUNTED_WINDOW_DAYS, 3, '窗口常量是 3 天（改了口径这里要跟着改）');
    assert.equal(c.from, '2026-12-06');
    assert.equal(c.to, AS_OF);
    // 5 轮 = 沃尔玛 + 亚马逊 + Shopee 两个币种轮 + TikTok 空轮；too-old / broken / selfcheck / not-select 都不算
    assert.equal(c.runCount, 5);
    assert.equal(c.selfcheckRuns, 1);
    assert.equal(c.readErrors.length, 1);
    assert.match(c.readErrors[0], /select-broken/);
    assert.deepEqual([...c.platforms.keys()].sort(), ['amazon', 'shopee', 'tiktok', 'walmart']);
    assert.equal(c.platforms.get('shopee').runCount, 2, '同平台两个币种是两轮');
    assert.equal(c.platforms.get('tiktok').runCount, 1, '没进算账的空轮也要数到');
    assert.equal(c.platforms.get('tiktok').rows.length, 0);
    // 天数口径改小：窗口外的轮次立刻消失
    const c1 = collectAccounted({boardsRoot, asOf: AS_OF, days: 1});
    assert.equal(c1.from, AS_OF);
    assert.ok(c1.platforms.has('tiktok'), '空轮在 AS_OF 当天，days=1 仍在');
    assert.equal(c1.platforms.get('shopee').runCount, 1, '12-07 的 Shopee 轮出窗，只剩 12-08 的 MYR 轮');
    // 目录不存在：不崩，写明原因
    const c2 = collectAccounted({boardsRoot: join(boardsRoot, 'nope'), asOf: AS_OF});
    assert.equal(c2.runCount, 0);
    assert.ok(c2.readErrors[0].includes('不存在'));
  } finally {
    clean(boardsRoot);
  }
});

// ---------------------------------------------------------------------------
// 2. 行分类：账算成的进表（含毛利为负的，标 loss），没算成的计数并带原因
// ---------------------------------------------------------------------------
test('分类：毛利为负也算算成了（标 loss），没轮到算账的进"没算成"；假设标签跟着行走', () => {
  const boardsRoot = buildBoards({withExtras: false});
  try {
    const c = collectAccounted({boardsRoot, asOf: AS_OF});

    const amazon = c.platforms.get('amazon');
    assert.equal(
      amazon.rows.length,
      3,
      '亚马逊收三行算成了的账：两行正毛利 + 一行负毛利（负毛利是算成了的结果，不算"没算成"）',
    );
    const ok = amazon.rows[0];
    assert.equal(ok.id, 'B0TEST1', '39.8% 的在夹具里排第一');
    assert.equal(ok.loss, false);
    assert.equal(ok.marginPct, 39.84);
    assert.equal(ok.grossProfitUsd, 5.29);
    assert.equal(ok.gapPt, 2.5);
    assert.equal(ok.tier, '主力', 'trialPlan.main 的 id 回填成主力档');
    assert.equal(ok.verdict, null, 'decide() 没下结论词就不编一个');
    assert.deepEqual(ok.assumptions, [
      '退货率按平台实测（类目接口回的）',
      '重量按 listing 实测',
      '广告费按主词点击价 ÷ 转化率扣（假设每单都靠广告）',
    ]);
    const neg = amazon.rows.find((r) => r.id === 'B0TEST2');
    assert.equal(neg.loss, true, '毛利为负：账算成了、结果是亏');
    assert.equal(neg.marginPct, -12.5);
    assert.equal(neg.tier, '观察', '档位照 trialPlan 回填');
    assert.equal(neg.trialReason, '毛利为负（-12.5%）', '没进试水的原因留着');
    const second = amazon.rows.find((r) => r.id === 'B0TEST4');
    assert.deepEqual(
      second.assumptions,
      ['退货率按卖家给的数', '账里没扣广告费（平台没给广告数据）'],
      '退货率三个来源里剩下的就是卖家给的',
    );

    assert.equal(amazon.failed.length, 1, '只有没轮到算账的那行算"没算成"');
    const notRun = amazon.failed.find((f) => f.reason.startsWith('没算账'));
    assert.ok(notRun, 'econ 为空 = 没轮到算账');

    const walmart = c.platforms.get('walmart');
    assert.equal(walmart.rows.length, 2, '沃尔玛两行都是亏的账，照样进表');
    assert.ok(walmart.rows.every((r) => r.loss === true));
    assert.equal(walmart.failed.length, 0, '亏不是"没算成"');

    const shopee = c.platforms.get('shopee');
    const sp = shopee.rows[0];
    assert.equal(sp.currency, 'SGD');
    assert.equal(sp.priceUsd, 9.99);
    assert.equal(sp.tier, '没分档', 'trialPlan 为 null 的轮次不编档位');
    assert.equal(sp.verdict, '可做');
    assert.deepEqual(sp.assumptions, [
      '退货率按行业基准估（不是平台实测）',
      '重量按人工假设',
      '履约费按人工假设',
      '广告费按售价 × 12% 假设扣',
    ]);
  } finally {
    clean(boardsRoot);
  }
});

// ---------------------------------------------------------------------------
// 3. 渲染：标题与首句、分组与币种、没算成、本期没算过
// ---------------------------------------------------------------------------
test('渲染：标题首句写明模型估不是实测；币种分开各一张表；没算成的计数在表里；没算过的平台不补 0', () => {
  const boardsRoot = buildBoards();
  try {
    const c = collectAccounted({boardsRoot, asOf: AS_OF});
    const sec = buildAccountedSection(c, {all: MOCK_ALL, limit: 10});
    const md = sec.markdown;

    assert.ok(md.startsWith(ACCOUNTED_HEADING), '标题自己开头，供自检认节');
    assert.match(md, /模型估的账，不是平台实测/);
    assert.match(md, /线索\*\*，先后不是推荐强度/);
    assert.match(md, /不构成跨平台对比/, '跨平台不横比绝对值的提醒要在');

    // 币种不混：Shopee 两币种各一张子表
    assert.match(md, /#### Shopee（SGD）/);
    assert.match(md, /#### Shopee（MYR）/);
    assert.match(md, /S\$12\.90（折 \$9\.99）/, '售价印站点币种，折算数只作参考一起印');
    assert.match(md, /RM25（折 \$5\.80）/);

    // 亏的账进表、排在最后、标"亏"，标题和首句都说清有几行亏
    assert.match(
      md,
      /扫到 5 轮选品输出，7 行账算成了（其中 3 行毛利为负，摆在各平台表的最后）；没算成的 1 行单列计数。/,
    );
    assert.match(md, /### Walmart（2 行，其中 2 行亏，来自 1 轮选品）/);
    assert.match(md, /-184\.2%（亏）/);
    assert.match(md, /-312\.2%（亏）/);
    assert.match(md, /-\$/, '亏的钱：负号在货币符号前面');
    assert.doesNotMatch(md, /\$-/, '不许印成 $-62.67 这种');
    assert.match(md, /账算出来是亏的：先看这行账的假设站不站得住/);
    // 亚马逊那张表：赚的两行在前，亏的那行沉到最后
    const amazonTable = md.slice(md.indexOf('### Amazon'), md.indexOf('### Walmart'));
    const positions = ['B0TEST1', 'B0TEST4', 'B0TEST2'].map((id) => amazonTable.indexOf(id));
    assert.ok(
      positions.every((p) => p >= 0),
      '三行都在亚马逊表里',
    );
    assert.ok(positions[0] < positions[1] && positions[1] < positions[2], '毛利率降序，亏行最后');

    // 没算成的只剩真没算的（没轮到算账那一行），计数与原因在表里
    assert.match(md, /### 没算成 \/ 没算上的（1 行，不混进上表）/);
    assert.match(md, /\| Amazon \| 1 \| 没算账/);
    assert.doesNotMatch(md, /\| Walmart \| 2 \| 毛利为负/, '亏不是"没算成"');

    // 没算过的平台：只列名字，不补 0（TikTok 有过一轮空轮，归"没有品进算账"，不算"没算过"）
    assert.match(md, /### 本期没算过的平台/);
    assert.match(md, /Temu、Mercado Libre（巴西）、1688、社媒（Reddit \/ Quora）：最近 3 天/);
    assert.match(md, /没算过不等于没有机会，也不补 0/);

    // 空轮平台：写"没有品进算账"，不说成账没算成
    assert.match(md, /### TikTok Shop（1 轮选品，没有品进算账）/);

    // 自检产物单独一句话
    assert.match(md, /另有 1 份自检产物/);

    assert.deepEqual(sanityIssues(md), [], '正文没有没格式化的值');
    assert.deepEqual(nonFiniteNumbers(sec.json), [], 'JSON 没有非有限数');
    assert.equal(sec.json.failedRowCount, 1);
    assert.equal(sec.json.rowCount, 7);
    assert.equal(sec.json.lossCount, 3);
    assert.equal(sec.json.platforms.find((p) => p.platform === 'walmart').lossCount, 2);
    assert.deepEqual(
      sec.json.noAccount.map((p) => p.platform),
      ['temu', 'mercado', 'ali1688', 'social'],
      '跑过轮次的平台不在"没算过"里',
    );

    // limit：某币种表被截断时要写明，被截掉的亏行也要点名（亚马逊 USD 3 行，limit=1 截到 1 行、截掉 1 行亏）
    const sec1 = buildAccountedSection(c, {all: MOCK_ALL, limit: 1});
    assert.match(sec1.markdown, /（共 3 行，每个币种只列毛利率最高的前 1 行；另有 1 行亏没列出来）/);
  } finally {
    clean(boardsRoot);
  }
});

// ---------------------------------------------------------------------------
// 4. 日报集成：新节紧跟利润看板，模型估的行不进实测主榜，两次生成一致
// ---------------------------------------------------------------------------
test('buildBrief：新节在利润看板之后、跨平台对比之前；profit.main 不混入模型值；产物体检干净', () => {
  const boardsRoot = buildBoards();
  const series = mkdtempSync(join(tmp, 'series-'));
  try {
    const opts = {asOf: AS_OF, series, boardsRoot};
    const result = buildBrief(opts);
    const md = result.markdown;
    const at = (h) => md.indexOf(h);
    assert.ok(at(ACCOUNTED_HEADING) > at('## 利润看板'), '算过账的品排在利润看板后面');
    assert.ok(at(ACCOUNTED_HEADING) < at('## 跨平台对比'), '排在跨平台对比前面');
    assert.equal(result.json.profit.main.length, 0, '系列快照为空时实测主榜为空——模型估的行不许填进来');
    assert.equal(result.json.accounted.runCount, 5);
    const shopee = result.json.accounted.platforms.find((p) => p.platform === 'shopee');
    assert.equal(shopee.rowCount, 2);
    assert.deepEqual(shopee.currencies, ['SGD', 'MYR']);
    assert.ok(
      result.json.accounted.conclusion.includes('模型估的') || result.json.accounted.conclusion.includes('账算成'),
      '结论行说清性质',
    );

    // 两次生成一致（纯函数，同输入同输出）
    const again = buildBrief(opts);
    assert.equal(again.markdown, md);

    assert.deepEqual(sanityIssues(md), []);
    assert.deepEqual(nonFiniteNumbers(result.json), []);
  } finally {
    clean(boardsRoot);
    clean(series);
  }
});

// ---------------------------------------------------------------------------
// 5. 空场景：没有选品输出的目录，写"没算过"，不补 0，不崩
// ---------------------------------------------------------------------------
test('空场景：boardsRoot 不存在时整节空着并写明，其余各节不受影响', () => {
  const series = mkdtempSync(join(tmp, 'series-'));
  try {
    const result = buildBrief({asOf: AS_OF, series, boardsRoot: join(series, 'boards')});
    assert.match(result.markdown, /没有找到选品轮次的算账输出/);
    assert.equal(result.json.accounted.runCount, 0);
    assert.equal(result.json.accounted.noAccount.length, MOCK_ALL.length, '所有平台都"本期没算过"');
    assert.ok(!/利润率 0\.0%/.test(result.markdown), '不许出现假 0');
    assert.deepEqual(sanityIssues(result.markdown), []);
  } finally {
    clean(series);
  }
});

// ---------------------------------------------------------------------------
// 6. 自检：flow 的自检清单认识这一节（缺了会点名，在了不报）
// ---------------------------------------------------------------------------
test('自检：清单里有「算过账的品」——节在时不点名缺节，缺节问题才报', async () => {
  const series = mkdtempSync(join(tmp, 'series-'));
  const out = mkdtempSync(join(tmp, 'out-'));
  try {
    let message = null;
    try {
      await buildFlow({date: AS_OF, series, out}, {day: AS_OF, log: () => {}, selfcheck: true});
      assert.fail('空 series 的自检应该因"没有快照"失败');
    } catch (err) {
      message = String(err?.message ?? err);
    }
    assert.match(message, /series\/ 里没有任何快照/, '自检按预期因空快照失败');
    assert.ok(!message.includes('日报缺这一节'), '算过账的品这节在，不许被点名缺节');
    assert.ok(existsSync(join(out, 'brief.md')), '自检产物落在指定目录');
  } finally {
    clean(series);
    clean(out);
  }
});

// ---------------------------------------------------------------------------
// Temu 全托管供货价账（2026-12-09）
// ---------------------------------------------------------------------------
test('Temu 供货价账：算成了的行标"收入是供货价、数是你给的"，没给数的写"供货价账缺 供货价…"，不写成"账不完整"', () => {
  const root = mkdtempSync(join(tmp, 'boards-temu-'));
  try {
    const dir = join(root, AS_OF, 'select-temu-blue-ocean');
    mkdirSync(dir, {recursive: true});
    const ok = {
      status: 'ok',
      marginPct: 48.9,
      grossProfit: 1.7,
      gapPt: null,
      adLabel: '不可判定',
      adCostPerOrder: null,
      missing: [],
      temu: {model: 'temu-supply', ok: true, missing: [], supplyPriceCny: 15, commissionPct: 8},
      caveats: [
        '保本拿货价 ¥14/件：1688 报价超过它就是亏的',
        '重量按你给的假设 0.5kg 算（平台不回重量）：国内段运费随这个假设变',
      ],
    };
    const miss = {
      status: 'ok',
      marginPct: null,
      grossProfit: null,
      missing: ['供货价', '后台扣点率', '国内段运费单价'],
      temu: {model: 'temu-supply', ok: false, missing: ['供货价', '后台扣点率', '国内段运费单价']},
      caveats: ['账没算成：缺供货价、后台扣点率、国内段运费单价。', '平台运费没给：扣点按零售价全额算，偏高估'],
    };
    writeFileSync(
      join(dir, 'select.json'),
      JSON.stringify({
        meta: {platform: 'temu', preset: 'temu-blue-ocean', currency: 'USD', day: AS_OF, site: 'US'},
        candidates: [
          {id: 'T1', title: 'Mop Hook Rack', market: 'Storage', price: 3.02, econ: ok, trial: {ready: true}},
          {
            id: 'T2',
            title: 'Drawer Divider',
            market: 'Storage',
            price: 5.5,
            econ: miss,
            trial: {ready: false, reason: '供货价账算不出（缺供货价、后台扣点率、国内段运费单价）'},
          },
        ],
      }),
    );
    const c = collectAccounted({boardsRoot: root, asOf: AS_OF});
    const g = c.platforms.get('temu');
    assert.equal(g.rows.length, 1, '缺卖家给的数的那条不算"算成了"');
    assert.equal(g.rows[0].id, 'T1');
    // 不写"退货率按卖家给的数""账里没扣广告费"：供货价账里没有这两项
    assert.deepEqual(g.rows[0].assumptions, [
      'Temu 全托管供货价账：收入是供货价、不是零售价',
      '供货价 / 后台扣点率 / 国内段运费是你给的数（平台没有公开费率表）',
      '重量按人工假设',
      '没扣包材、售后扣款、滞销损失、资金占用',
    ]);
    assert.equal(g.failed.length, 1);
    assert.match(g.failed[0].reason, /供货价账缺 供货价、后台扣点率、国内段运费单价/);
    assert.ok(!/账不完整/.test(g.failed[0].reason));
    const sec = buildAccountedSection(c, {all: MOCK_ALL});
    assert.match(typeof sec === 'string' ? sec : JSON.stringify(sec), /Temu 全托管供货价账/);
  } finally {
    clean(root);
  }
});
