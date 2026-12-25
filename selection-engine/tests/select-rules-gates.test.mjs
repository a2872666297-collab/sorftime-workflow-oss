// select-rules-gates.test.mjs — 类目回锅、详情可救性、重复扫描、行动条件与标题级闸门（从 select-rules.test.mjs 拆出，纯规则）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {productVetoReasons} from '../programs/select/product-rules.mjs';
import {
  AD_EXCLUDE_STATUS,
  chooseMainKeyword,
  decide,
  detailCanFix,
  detailUnfixable,
  historySeededMarkets,
  inCategory,
  isRecentFlop,
  mergeMarketHistory,
  monthsSince,
  pickNames,
  rankMarkets,
} from '../programs/select/rules.mjs';
import {NOW} from './_select-rules-helpers.mjs';

test('老出货类目回锅：只挑出过可做、没被排除、30 天内查过的；最近扫的排前面（不按往轮可做数）；只认同一预设同一站点出的货；发现层已带回的不重复；关掉 / 没战绩回空', () => {
  const history = {
    a: {name: 'Grip Strengtheners', day: '2026-12-03', status: '候选', viable: 3, picked: 5, runs: 2},
    b: {name: 'Coat Hooks', day: '2026-12-03', status: '候选', viable: 1, picked: 4, runs: 3},
    fresh: {name: 'Squeegees', day: '2026-12-04', status: '候选', viable: 1, picked: 1, runs: 1},
    // 旧管线留下的部门级大类：往轮可做数最高，但三天前扫的 → 排在最近扫的后面（2026-12-04 回放查出的坑：按可做数排它第一）
    legacy: {name: 'Kitchen & Dining', day: '2026-12-01', status: '候选', viable: 14, picked: 12, runs: 2},
    c: {name: 'Never Yielded', day: '2026-12-03', status: '候选', viable: 0, picked: 9, runs: 4},
    d: {name: 'Kicked Out', day: '2026-12-03', status: '排除：品牌高度垄断', viable: 1, picked: 1, runs: 5},
    e: {name: 'Too Old', day: '2026-11-01', status: '候选', viable: 2, picked: 2, runs: 1},
    f: {name: '   ', day: '2026-12-03', status: '候选', viable: 2, picked: 2, runs: 1},
  };
  const out = historySeededMarkets(history, {day: '2026-12-04', count: 10});
  assert.deepEqual(
    out.map((x) => x.rec.id),
    ['fresh', 'a', 'b', 'legacy'],
    '最近扫的在前；同一天里按往轮可做数（a 3 > b 1）；没出过可做的、被排除的、超过 30 天的、没名字的都不进',
  );
  assert.equal(out[0].rec.fromHistory, true);
  assert.equal(out[0].rec.direction, '往轮出货');
  assert.deepEqual(out[0].indexRows, [], '回锅的类目手里没有隐赚行，货靠按节点精准捞');
  assert.equal(out[0].score, null, '发现层的分是空的，报告里不许拿 0 分充数');
  assert.deepEqual(
    historySeededMarkets(history, {day: '2026-12-04', count: 2}).map((x) => x.rec.id),
    ['fresh', 'a'],
    '按 --from-history 截断',
  );
  assert.deepEqual(historySeededMarkets(history, {day: '2026-12-04', count: 0}), [], '--from-history=0 关掉');
  // 发现层已经带回的类目不重复进（它们本来就在池子里，带着隐赚行）
  assert.deepEqual(
    historySeededMarkets(history, {day: '2026-12-04', count: 10, exclude: ['fresh', 'a', 'b']}).map((x) => x.rec.id),
    ['legacy'],
    '带回的都跳过',
  );
  assert.deepEqual(historySeededMarkets({}, {day: '2026-12-04', count: 10}), [], '没有战绩表就回空');
  assert.deepEqual(historySeededMarkets(null, {day: '2026-12-04', count: 10}), [], '战绩表读坏了也不崩');

  // 记录上带预设 / 站点标记的：只在同一预设、同一站点下回锅；没带标记的老记录不挡
  const stamped = {
    a: {...history.a, preset: 'selection-low-barrier', platform: 'amazon', site: 'US'},
    other: {...history.fresh, name: 'Big Shelves', preset: 'selection-home', platform: 'amazon', site: 'US'},
    de: {...history.fresh, name: 'DE Thing', preset: 'selection-low-barrier', platform: 'amazon', site: 'DE'},
    wm: {...history.fresh, name: 'WM Thing', preset: 'selection-low-barrier', platform: 'walmart', site: 'US'},
    old: {...history.b, preset: null},
  };
  assert.deepEqual(
    historySeededMarkets(stamped, {
      day: '2026-12-04',
      count: 10,
      preset: 'selection-low-barrier',
      platform: 'amazon',
      site: 'US',
    }).map((x) => x.rec.id),
    ['a', 'old'],
    '别的预设、别的站点、别的平台出的货不回锅；老记录认不出，照旧回锅',
  );
  // 调用方没传预设（只传了站点）：只挡站点对不上的
  assert.deepEqual(
    historySeededMarkets(stamped, {day: '2026-12-04', count: 10, site: 'US'}).map((x) => x.rec.id),
    ['other', 'wm', 'a', 'old'],
  );

  // 把回锅的和发现层的放一起排：回锅的排在没查过的前面（rankMarkets 认战绩，不要求发现层给分）
  const ranked = rankMarkets([...out, {rec: {id: 'z', name: 'Brand New'}, score: null, indexRows: []}], {
    take: 9,
    history,
    day: '2026-12-04',
  });
  assert.deepEqual(
    ranked.map((x) => x.rec.id),
    ['a', 'legacy', 'fresh', 'b', 'z'],
    '出过货的都在没查过的前面（这里只看往轮可做数给的加权）',
  );
  // 战绩合并时把预设 / 站点记上，下一轮回锅才知道这条是哪套规则下出的货
  const stamped2 = mergeMarketHistory(
    {1: {viable: 5, picked: 2, runs: 1}},
    [
      {
        nodeId: '1',
        viable: 3,
        picked: 1,
        status: '候选',
        preset: 'selection-low-barrier',
        platform: 'amazon',
        site: 'US',
      },
    ],
    {day: '2026-11-25'},
  );
  assert.deepEqual(
    [stamped2['1'].preset, stamped2['1'].platform, stamped2['1'].site],
    ['selection-low-barrier', 'amazon', 'US'],
  );
  const unstamped = mergeMarketHistory(stamped2, [{nodeId: '1', viable: 0, picked: 0, status: '未取到'}], {
    day: '2026-11-26',
  });
  assert.equal(unstamped['1'].preset, 'selection-low-barrier', '这一轮没带标记时沿用旧标记，不把它抹掉');
  // 详情数 / 判过的行数也记进战绩："刚扫过又没出货"靠它们认"完整扫过"
  const counted = mergeMarketHistory({}, [{nodeId: '9', viable: 0, picked: 5, status: '候选', probed: 6, judged: 40}], {
    day: '2026-12-04',
  });
  assert.deepEqual([counted['9'].probed, counted['9'].judged], [6, 40]);
});

test('待核原因详情救不救得了：只有重量 / 履约费没采到、高售价等履约费的才救得了；专车专用 / 红海类目 / 广告费算不出救不了', () => {
  const fix = (verdict, pending) => ({verdict, pending});
  assert.equal(detailCanFix(fix('待核', ['重量没采到，判不了轻小件/重大件'])), true);
  assert.equal(detailCanFix(fix('待核', ['履约费没采到，判不了履约费占比'])), true);
  assert.equal(detailCanFix(fix('待核', ['重量没采到，判不了轻小件/重大件', '履约费没采到，判不了履约费占比'])), true);
  assert.equal(
    detailCanFix(
      fix('待核', ['售价 $48 是类目均价 $24.74 的 1.9 倍：先核靠什么卖高价（网红/品牌/套装？），白牌可能卖不到这个价']),
    ),
    true,
    '高售价要等履约费到了才能算白牌退路，有机会救',
  );
  // 救不了的
  assert.equal(
    detailCanFix(
      fix('待核', [
        '重量没采到，判不了轻小件/重大件',
        '专车专用件（「for Tesla」）：吃具体车型与年款改款，备货别压太深，核实 1688 公模是否匹配最新款',
      ]),
    ),
    false,
    '有一项救不了就救不了',
  );
  assert.equal(
    detailCanFix(fix('待核', ['所在类目是红海（平均评论 5000 条），单品看着好也要先核它靠什么活下来'])),
    false,
  );
  assert.equal(detailCanFix(fix('待核', ['广告费占售价比算不出'])), false);
  assert.equal(detailCanFix(fix('待核', ['上架 1.5 个月，需求还没验证'])), false);
  assert.equal(
    detailCanFix(
      fix('待核', [
        '按类目均价 $12.17 算白牌退路：光佣金 + 履约费 $5.72 + 主词广告 $4.86 就已倒贴 $0.24（卖不到高价会直接亏穿）',
      ]),
    ),
    false,
    '这是查完详情才算得出来的结论，再查一次也一样',
  );
  assert.equal(detailCanFix(fix('可做', [])), false, '本来就是可做的，不需要救');
  assert.equal(detailCanFix(fix('待核', [])), false, '没有待核原因却停在待核的，救不了');
  assert.equal(detailCanFix(null), false);
  // 排详情先后用的：有待核原因且里有救不了的才算"救不了"；没有待核原因的不算
  assert.equal(
    detailUnfixable(fix('待核', ['重量没采到，判不了轻小件/重大件', '专车专用件（「for Tesla」）：吃具体车型'])),
    true,
  );
  assert.equal(detailUnfixable(fix('待核', ['重量没采到，判不了轻小件/重大件'])), false);
  assert.equal(detailUnfixable(fix('可做', [])), false);
  assert.equal(detailUnfixable({row: {id: 'x'}}), false, '老数据没带 pending 的不算救不了');
});

test('刚扫过又没出货的类目几天内不重复扫：只跳完整扫完、0 可做的；被截断的 / 数据没取到的 / 别的预设下的 / 别的规则下扫的不跳', () => {
  const mk = (id, total) => ({rec: {id, name: id}, score: {total}});
  const history = {
    flatProbed: {viable: 0, picked: 20, status: '候选', day: '2026-12-03', probed: 9, judged: 45, scannedSig: 'r1'},
    flatJudged: {viable: 0, picked: 0, status: '候选', day: '2026-12-04', probed: 0, judged: 22, scannedSig: 'r1'},
    cutOff: {viable: 0, picked: 0, status: '候选', day: '2026-12-04', probed: 0, judged: 2},
    noData: {viable: 0, picked: 0, status: '未取到', day: '2026-12-04', probed: 0, judged: 22},
    old: {viable: 0, picked: 20, status: '候选', day: '2026-11-20', probed: 9, judged: 45},
    excluded: {
      viable: 0,
      picked: 0,
      status: '排除：首批详情全部超重',
      day: '2026-12-04',
      probed: 6,
      judged: 40,
      excludedDay: '2026-12-04',
      excludedFormSig: 'f1',
      excludedSig: 'r1',
    },
    otherPreset: {
      viable: 0,
      picked: 0,
      status: '候选',
      day: '2026-12-04',
      probed: 6,
      judged: 40,
      preset: 'selection-home',
      scannedSig: 'r1',
    },
    samePreset: {
      viable: 0,
      picked: 0,
      status: '候选',
      day: '2026-12-04',
      probed: 6,
      judged: 40,
      preset: 'selection-low-barrier',
      scannedSig: 'r1',
    },
    // 同样是昨天扫完 0 可做，但按别的规则扫的 / 老记录没带规则指纹（2026-12-04）："0 可做"是某一套规则下的结论，规则换过了就得重新看
    otherRule: {
      viable: 0,
      picked: 0,
      status: '候选',
      day: '2026-12-04',
      probed: 6,
      judged: 40,
      preset: 'selection-low-barrier',
      scannedSig: 'r0',
    },
    legacy: {
      viable: 0,
      picked: 0,
      status: '候选',
      day: '2026-12-04',
      probed: 6,
      judged: 40,
      preset: 'selection-low-barrier',
    },
    yields: {viable: 1, picked: 3, status: '候选', day: '2026-12-04', probed: 2, judged: 30},
    fresh: {},
  };
  const ids = Object.keys(history);
  const list = ids.map((id) => mk(id, 0));
  const opts = {
    take: 20,
    history,
    day: '2026-12-04',
    ruleSig: 'r1',
    formSig: 'f1',
    flopSkipDays: 2,
    preset: 'selection-low-barrier',
  };
  const out = rankMarkets(list, opts).map((x) => x.rec.id);
  assert.ok(
    !out.includes('flatProbed') && !out.includes('flatJudged') && !out.includes('samePreset'),
    '刚扫过又没出货的跳掉',
  );
  assert.ok(out.includes('cutOff'), '被调用上限截断的不跳');
  assert.ok(out.includes('noData'), '数据没取到的不跳');
  assert.ok(out.includes('old'), '超过天数的不跳');
  assert.ok(out.includes('otherPreset'), '别的预设下的记录不替它跳');
  assert.ok(
    out.includes('otherRule') && out.includes('legacy'),
    '按别的规则扫出来的 0 可做、老记录没带规则指纹的：规则换过了，重新看',
  );
  assert.ok(out.includes('yields') && out.includes('fresh'), '出过货的、没查过的照常在');
  assert.ok(!out.includes('excluded'), '被排除的走它自己的 7 天排除记忆（规则指纹相同）');
  // 关掉 → 不跳
  const off = rankMarkets(list, {...opts, flopSkipDays: 0}).map((x) => x.rec.id);
  assert.ok(off.includes('flatProbed') && off.includes('samePreset'), '--flop-skip=0 不跳');
  // 单条判断
  assert.equal(isRecentFlop(history.flatProbed, {day: '2026-12-04', days: 2, preset: 'selection-low-barrier'}), true);
  assert.equal(
    isRecentFlop(history.flatProbed, {day: '2026-12-06', days: 2, preset: 'selection-low-barrier'}),
    false,
    '过了天数就不算',
  );
  assert.equal(isRecentFlop(history.cutOff, {day: '2026-12-04', days: 2}), false);
  assert.equal(isRecentFlop(undefined, {day: '2026-12-04', days: 2}), false);
  assert.equal(isRecentFlop(history.flatProbed, {day: '2026-12-04', days: 0}), false, 'days = 0 等于关掉');
  // 规则指纹：同指纹才算；指纹不同、老记录没带指纹的不算；不传 ruleSig 时是老行为
  const flopArgs = {day: '2026-12-04', days: 2, preset: 'selection-low-barrier'};
  assert.equal(isRecentFlop(history.samePreset, {...flopArgs, ruleSig: 'r1'}), true, '同一套规则下刚扫过又没出货');
  assert.equal(isRecentFlop(history.otherRule, {...flopArgs, ruleSig: 'r1'}), false, '规则指纹不同：不算');
  assert.equal(isRecentFlop(history.legacy, {...flopArgs, ruleSig: 'r1'}), false, '老记录没带规则指纹：不算');
  assert.equal(isRecentFlop(history.legacy, flopArgs), true, '不传 ruleSig 是老行为');
  // 战绩表落盘时带上这一轮的规则指纹（给了 scanSig 就记 scanSig：它含品级规则版本）
  const merged = mergeMarketHistory(
    {keep: {name: 'Keep', day: '2026-11-01', viable: 0, scannedSig: 'r0'}},
    [{nodeId: 'x', name: 'X', status: '候选', viable: 0, picked: 0}],
    {day: '2026-12-04', ruleSig: 'r1'},
  );
  assert.equal(merged.x.scannedSig, 'r1');
  assert.equal(merged.keep.scannedSig, 'r0', '这一轮没扫到的类目，原来的记录不动');
  const mergedScan = mergeMarketHistory({}, [{nodeId: 'y', name: 'Y', status: '候选', viable: 0, picked: 0}], {
    day: '2026-12-04',
    ruleSig: 'r1',
    scanSig: 's9',
  });
  assert.equal(mergedScan.y.scannedSig, 's9', '给了 scanSig 就记它');
  // 品级规则换了（scanSig 变了）：昨天 0 出货的类目要重新看，别的类目排除记忆不受影响
  const flopHist = {justFlop: {...history.samePreset}, owned: {...history.excluded}};
  const opts2 = {
    take: 8,
    history: flopHist,
    day: '2026-12-04',
    ruleSig: 'r1',
    formSig: 'f1',
    flopSkipDays: 2,
    preset: 'selection-low-barrier',
  };
  assert.deepEqual(
    rankMarkets(
      ['justFlop', 'owned'].map((i) => mk(i, 0)),
      opts2,
    ).map((x) => x.rec.id),
    [],
    '同一套规则下：0 出货的和被排除的都跳',
  );
  assert.deepEqual(
    rankMarkets(
      ['justFlop', 'owned'].map((i) => mk(i, 0)),
      {...opts2, scanSig: 's9'},
    ).map((x) => x.rec.id),
    ['justFlop'],
    '品级规则换了：0 出货的重新看；排除记忆（ruleSig 没变）照旧跳',
  );
});

test('老规则记下的"排除：广告费过高"默认不再压着类目（这条线只贴提醒）；显式硬卡才照旧跳过；别的排除不受影响', () => {
  const mk = (id) => ({rec: {id, name: id}, score: {total: 10}});
  const history = {
    adOld: {
      viable: 0,
      picked: 0,
      status: AD_EXCLUDE_STATUS,
      day: '2026-12-03',
      excludedDay: '2026-12-03',
      excludedSig: 'r1',
    },
    owned: {
      viable: 0,
      picked: 0,
      status: '排除：亚马逊自营垄断',
      day: '2026-12-03',
      excludedDay: '2026-12-03',
      excludedSig: 'r1',
    },
  };
  const list = ['adOld', 'owned'].map(mk);
  assert.deepEqual(
    rankMarkets(list, {take: 8, history, day: '2026-12-04', ruleSig: 'r1'}).map((x) => x.rec.id),
    ['adOld'],
    '广告费过高的排除放出来重新看；自营垄断的照旧跳过',
  );
  assert.deepEqual(
    rankMarkets(list, {take: 8, history, day: '2026-12-04', ruleSig: 'r1', adExcludeHard: true}).map((x) => x.rec.id),
    [],
    '显式硬卡（adShareSoft: false）：同一套规则下的广告费排除照旧跳过',
  );
  assert.deepEqual(
    rankMarkets(list, {take: 8, history, day: '2026-12-04'}).map((x) => x.rec.id),
    ['adOld'],
    '不传 ruleSig 的老调用方：别的排除照旧跳，广告费排除照样放出来',
  );
});

test('行动条件与停止条件：每条对应一个算出来的数；出价只有亚马逊有才写；没查的写没查', () => {
  const base = {id: 'A', econ: null, returnRate: 3, star: 4.5};
  const d0 = decide(base);
  assert.ok(d0.go.some((x) => x.includes('退货率 3%')));
  assert.ok(d0.check.some((x) => x.includes('没有算账')));
  assert.ok(d0.check.includes('专利未查'));
  const d1 = decide({...base, econ: {gapPt: -5}, patent: {riskLevel: 'high'}, trend: {growthPct: -12}});
  assert.ok(d1.stop.some((x) => x.includes('高 5 个点')));
  assert.ok(d1.stop.some((x) => x.includes('跌 12%')));
  assert.ok(d1.stop.some((x) => x.includes('专利')));
  const d2 = decide({...base, signals: {traffic: {top: [{keyword: 'yoga mat', volume: 1200, bid: 1.2}]}}});
  assert.ok(d2.check.includes('最大流量词「yoga mat」月搜 1200，建议出价 $1.2'));
  const d3 = decide({
    ...base,
    signals: {traffic: {top: [{keyword: 'yoga mat', volume: 1200, ad: null, organic: '1,3/40'}]}},
  });
  assert.ok(d3.check.includes('最大流量词「yoga mat」月搜 1200，只在自然位曝光'), '没有出价就不写出价');
});

test('认证文案：家纺只出合规标签提醒；服装出认证，并把 FTC 标签义务单列', () => {
  const base = {id: 'A', econ: null, returnRate: 3, star: 4.5};
  const blanket = decide({...base, title: 'Wool Blanket', market: 'Bed Throws'});
  assert.ok(blanket.check.some((x) => x.includes('合规标签') && x.includes('家纺/家居纺织品')));
  assert.ok(!blanket.check.some((x) => x.startsWith('认证：命中')), '家纺不该写成认证');

  const tee = decide({...base, title: 'Cotton T-Shirt for Men', market: 'Apparel'});
  assert.ok(tee.check.some((x) => x.startsWith('认证：命中 1 条线') && x.includes('服装用纺织品')));
  assert.ok(
    tee.check.some((x) => x.includes('合规标签：FTC 纤维成分与产地标签') && x.includes('不是认证硬门')),
    '服装的 FTC 标签义务要单列',
  );
});

test('定词与认类：主词优先与标题有共同词的；拉榜词必须含类目核心名词；品在不在细类下先认节点再认名字', () => {
  const kws = [
    {keyword: 'book shelf', searchVolume: 9000},
    {keyword: 'shelf bracket', searchVolume: 3000},
    {keyword: 'iphone', searchVolume: 99999},
  ];
  const c = chooseMainKeyword(kws, null, 'Floating Shelf Bracket 5 Pack');
  assert.equal(c.main, 'shelf bracket');
  assert.equal(c.by, '与本品标题共同词最多，其中搜索量最大');
  assert.equal(
    chooseMainKeyword(kws.slice(0, 2), null, 'Unrelated Widget').main,
    'book shelf',
    '没有共同词就退回搜索量最大，并写明原因',
  );
  assert.equal(chooseMainKeyword(kws.slice(0, 2), null, 'Unrelated Widget').by, '搜索量最大（与标题无共同词）');
  assert.deepEqual(
    pickNames(kws, 'Shelf Brackets', {max: 3}),
    ['shelf bracket', 'book shelf'],
    '共同词多的排前面；iphone 这种品牌泛词不进',
  );
  assert.deepEqual(pickNames(kws, 'Book Shelves', {max: 3}), ['book shelf']);
  const inNode = inCategory({subCategories: [{nodeId: '1001'}]}, {id: '1001', name: 'Whatever'});
  assert.deepEqual(inNode, {in: true, how: 'node'});
  assert.equal(
    inCategory({subCategories: [{name: 'Storage Bins', nodeId: '9'}]}, {id: '1001', name: 'Storage Bins'}).how,
    'name',
  );
  assert.equal(
    inCategory({subCategories: [{name: 'Water Bottles', nodeId: '9'}]}, {id: '1001', name: 'Storage Bins'}).in,
    false,
  );
});

test('上架月数：认不出的日期、2000 年以前的哨兵都回 null', () => {
  assert.ok(
    Math.abs(monthsSince('2026-03-01', NOW) - 8.8) < 0.2,
    `3 月 1 日到 11 月 25 日约 8.8 个月，实际 ${monthsSince('2026-03-01', NOW)}`,
  );
  assert.equal(monthsSince('1969-12-31', NOW), null);
  assert.equal(monthsSince('', NOW), null);
});

test('标题级否决：品牌型号品、季节品、音像IP周边都要挡住（2026-12-01 实跑三个假阳性）', async () => {
  // ① Clocks 类目里的品牌原子钟
  assert.ok(
    productVetoReasons('La Crosse Technology Atomic Wall Clock, Metal, 10” (404-54667)').includes('品牌型号品'),
  );
  // ② Party Games 类目里的万圣节游戏
  assert.ok(
    productVetoReasons('Halloween Party Games, Pumpkin vs Ghost Catch Toss Game for Adults').includes('季节品'),
  );
  // ③ Photo Albums 类目里的 K-pop 专辑
  assert.ok(
    productVetoReasons('ENHYPEN [4th Mini Album DARK BLOOD](FULL Ver.) + 3 Extra Photocards Set').includes(
      '音像出版物/IP周边',
    ),
  );
  // ④ 授权周边（Paladone Minions）：'Officially Licensed' 必须命中，大写也算
  assert.ok(productVetoReasons('Paladone Minions Bob Alarm Clock - Officially Licensed Minion Merchandise').length > 0);
  // 正常品不许误伤
  assert.deepEqual(productVetoReasons('Bamboo Drawer Organizer for Kitchen Utensils'), []);
  assert.deepEqual(productVetoReasons('Stainless Steel Wall Clock 10 inch Silent'), []);
});

test('预演漏斗：标题否决在最前面，便宜的闸先挡（省下的都是真钱）', async () => {
  const {funnel} = await import('../programs/preflight.mjs');
  const mk = (id, title, extra = {}) => ({
    id,
    title,
    price: 30,
    sales: 500,
    reviews: 100,
    star: 4.5,
    weightKg: 0.5,
    trend: {growthPct: 20, priorAvg: 200},
    econ: {marginPct: 40, gapPt: 20},
    ...extra,
  });
  const products = [
    mk('A', 'Bamboo Drawer Organizer'),
    mk('B', 'Christmas Tree Ornaments Set'),
    mk('C', 'Photo Frame', {weightKg: null}),
    mk('D', 'Kitchen Utensil Holder', {trend: {growthPct: -5, priorAvg: 200}}),
    mk('E', 'Desk Organizer', {econ: {marginPct: null, gapPt: null}}),
  ];
  const {steps, survivors} = funnel(products);
  const byName = Object.fromEntries(steps.map((s) => [s.name, s]));
  assert.equal(byName['标题否决（品牌/季节/IP）'].after, 4, '圣诞品必须在第一关就被挡，不许花一分钱');
  assert.equal(byName['形态白名单（收纳/挂钩/夹/袋/垫/刷…）'].after, 3, 'Photo Frame 不在白名单形态里 → 待核');
  assert.equal(byName['在涨（近 3 个月 >0 且基数 ≥30）'].after, 2);
  assert.equal(byName['有重量（到岸成本的前提）'].after, 2);
  assert.equal(byName['毛利算得出'].after, 1);
  assert.deepEqual(
    survivors.map((p) => p.id),
    ['A'],
  );
});

test('抛货判据不许误伤收纳/配件（用户指正：blanket storage bag、curtain rod bracket 都是轻小件）', async () => {
  // 真抛货，要挡
  assert.ok(productVetoReasons('Queen Comforter Set, Fluffy Green Gingham Plaid Bedding').includes('抛货大件'));
  assert.ok(productVetoReasons('Oversized King Blanket for Bed').includes('抛货大件'));
  // 收纳/配件，不许误伤
  assert.ok(!productVetoReasons('Blanket Storage Bag with Zipper, Set of 2').includes('抛货大件'));
  assert.ok(!productVetoReasons('Curtain Rod Bracket Heavy Duty, 4 Pack').includes('抛货大件'));
  assert.ok(!productVetoReasons('Pillow Case Organizer Under Bed').includes('抛货大件'));
});

test('白名单：标题里必须有"能做的形态"名词，带电/食品/软件类形态进不来', async () => {
  const {allowedForm} = await import('../programs/select/product-rules.mjs');
  assert.equal(allowedForm('Under Sink Organizer, 2 Pack'), 'organizer');
  assert.equal(allowedForm('Adhesive Wall Hooks Heavy Duty 12 Pack'), 'hooks');
  assert.equal(allowedForm('Handheld steamer for Clothes, travel steamer'), null, '挂烫机不是能做的形态（带电）');
  assert.equal(allowedForm('Bariatric Advantage Chewable Iron 60 mg'), null, '补铁剂不是收纳件');
  assert.equal(allowedForm('Sticky Rice Professional Thai Chef Grade Cookware'), null);
});
