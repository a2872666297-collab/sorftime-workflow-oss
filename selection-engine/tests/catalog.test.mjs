// tests/catalog.test.mjs — 环节目录（2026-12-02 重构：三层 + 两级编号）
//
// 守的规则（见 docs/架构-三层与编号.md）：
//   ① 主编号只给环节：1..N 连续、每条写全、level 只能是「一整套」；
//   ② 预设挂在环节下面（选品 38 个打法），不占编号；
//   ③ 数据面（market/dive/brief）不占环节号，只能按 key 调用；
//   ④ 老编号进 aliases：指向存在的预设或数据面，能跑；
//   ⑤ 文档由 renderCatalog 生成，手改会被抓出来。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  loadCatalog,
  PROGRAMS,
  findStage,
  findSurface,
  findAlias,
  renderCatalog,
  toArgv,
  validateCatalog,
} from '../programs/catalog.mjs';
import {catalogDocDrift, renderCatalogDoc} from '../programs/render-docs.mjs';
import {SELECT_PRESETS} from '../programs/select/presets.mjs';
import {VIEWS} from '../programs/market.mjs';
import {main} from '../programs/run.mjs';

const doc = loadCatalog();

test('目录合格：环节连续、写全、预设真实、数据面参数真实、别名有指向', () => {
  const check = validateCatalog(doc);
  assert.deepEqual(check.errors, []);
});

test('环节 1..13：编号连续、level 都是「一整套」、状态只有已上线/计划', () => {
  const nums = doc.stages.map((s) => s.num).sort((a, b) => a - b);
  assert.deepEqual(
    nums,
    Array.from({length: doc.stages.length}, (_, i) => i + 1),
  );
  for (const s of doc.stages) {
    assert.equal(s.level, '一整套', `${s.key} 的主表环节必须是一整套`);
    assert.ok(['已上线', '计划'].includes(s.status), `${s.key} 状态不合法`);
    assert.ok(s.question && s.input && s.how, `${s.key} 没写清问什么/输入/怎么跑`);
    assert.equal(s.program === 'select' || s.program === 'stage', true, `${s.key} 环节只能用 select 或 stage 程序`);
  }
  assert.ok(doc.stages.filter((s) => s.status === '已上线').length >= 6, '已上线环节至少 6 个');
});

test('选品环节挂全部 38 个打法预设，且老编号对得上', () => {
  const sel = findStage(doc, 'selection');
  assert.ok(sel, '没有选品环节');
  assert.equal(sel.presets.length, Object.keys(SELECT_PRESETS).length);
  for (const pr of sel.presets) {
    const real = SELECT_PRESETS[pr.key];
    assert.ok(real, `预设 ${pr.key} 不存在`);
    assert.equal(real.num, pr.oldNum, `${pr.key} 的老编号对不上`);
  }
});

test('数据面 57 条：视角存在、必填参数齐、程序是 dive/market/brief', () => {
  // 55 条原有 + 1 条美客多关键词找品（2026-12-02）+ 1 条全球消费者偏好（2026-12-15）
  assert.equal(doc.dataSurfaces.length, 57);
  for (const w of doc.dataSurfaces) {
    assert.ok(['dive', 'market', 'brief'].includes(w.program), `${w.key} 不该出现在数据面`);
    if (w.program === 'market') {
      const view = VIEWS[w.view];
      assert.ok(view, `${w.key} 的视角不存在`);
      for (const k of view.needs) assert.notEqual(w.args?.[k], undefined, `${w.key} 缺 --${k}`);
    }
  }
});

test('别名 93 条：老编号指向存在的预设或数据面', () => {
  assert.equal(Object.keys(doc.aliases).length, 93);
  for (const [num, target] of Object.entries(doc.aliases)) {
    if (target.type === 'preset') {
      assert.ok(SELECT_PRESETS[target.preset], `别名 ${num} 的预设不存在`);
      assert.equal(findStage(doc, String(target.stage))?.key, 'selection');
    } else {
      assert.ok(findSurface(doc, target.key), `别名 ${num} 的数据面不存在`);
    }
  }
});

test('解析：环节号 → stage；环节 + --preset → select；数据面 key → 对应程序', () => {
  const listing = toArgv(doc, '2', {id: 'B0TEST'});
  assert.equal(listing.program, 'stage');
  assert.ok(listing.argv.includes('--stage=listing'));
  assert.ok(listing.argv.includes('--id=B0TEST'));

  const sel = toArgv(doc, '1', {preset: 'selection-blue-ocean', markets: 3});
  assert.equal(sel.program, 'select');
  assert.deepEqual(sel.argv, ['--preset=selection-blue-ocean', '--markets=3']);

  const kw = toArgv(doc, 'keyword', {keyword: 'storage box'});
  assert.equal(kw.program, 'market');
  assert.deepEqual(kw.argv, ['keyword', '--keyword=storage box']);
  assert.match(kw.note, /数据面/);

  const missing = toArgv(doc, '2', {});
  assert.ok(missing.missing.includes('id'), '没给 --id 要能报出来');

  assert.equal(toArgv(doc, '没有这个东西'), null);
});

test('老编号仍能跑：1–22 指回选品预设，23–93 指回数据面', () => {
  const old80 = toArgv(doc, '80');
  assert.equal(old80.program, 'select');
  assert.equal(old80.argv[0], '--preset=selection-hidden-profit-index');
  assert.match(old80.note, /老编号 80/);
  const old23 = toArgv(doc, '23');
  assert.equal(old23.program, 'market');
  assert.equal(old23.argv[0], 'category');
  assert.equal(findAlias(doc, '93').type, 'surface');
});

test('计划中的环节：解析出来有说明（用合成目录测；真实目录 13 个环节已全部上线）', () => {
  assert.equal(doc.stages.filter((s) => s.status === '计划').length, 0, '13 个环节应该全部已上线');
  const synthetic = {
    stages: [
      {
        num: 1,
        key: 'x',
        name: 'X',
        level: '一整套',
        program: 'stage',
        input: 'ASIN',
        status: '计划',
        question: 'q',
        how: 'h',
        args: {stage: 'x'},
      },
    ],
    dataSurfaces: [],
    aliases: {},
  };
  const plan = toArgv(synthetic, '1');
  assert.match(plan.note, /计划/);
});

test('--list：环节、数据面、选品预设三段都列出来（全程离线）', async () => {
  const lines = [];
  const orig = console.log;
  console.log = (l = '') => lines.push(String(l));
  try {
    assert.equal(await main(['--list']), null);
  } finally {
    console.log = orig;
  }
  const text = lines.join('\n');
  assert.match(text, /环节（一整套/);
  assert.match(text, /数据面（取数通道/);
  assert.match(text, /个打法预设/);
  assert.match(text, /Listing 全项诊断/);
});

test('渲染成文档：环节表 + 数据面附录 + 预设表；生成文件与函数输出同步', () => {
  const md = renderCatalog(doc);
  assert.match(md, /## 一、环节/);
  assert.match(md, /## 二、数据面/);
  assert.match(md, /## 三、选品环节的 38 个打法预设/);
  assert.ok(md.includes('selection-ali1688-sourcing'));
  assert.ok(!md.includes('undefined'));
  const drift = catalogDocDrift(doc);
  assert.equal(drift.ok, true, `docs/工作流总表.md 与目录不同步：${drift.reason ?? ''}`);
  assert.ok(renderCatalogDoc(doc).includes(md));
});

test('校验能抓空壳：缺环节、环节写不全、别名乱指', () => {
  const bad = {
    version: 3,
    stages: [{num: 1, key: 'x', program: 'stage', level: '擦线', status: '已上线'}],
    dataSurfaces: [],
    aliases: {9: {type: 'preset', preset: 'nope', stage: 1}},
  };
  const {ok, errors} = validateCatalog(bad);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => /level/.test(e)));
  assert.ok(errors.some((e) => /缺 \d+ 号/.test(e)));
  assert.ok(errors.some((e) => /别名 9/.test(e)));
});

test('程序名可以直接当第一个参数（转发，不查目录）', () => {
  for (const name of ['select', 'stage', 'dive', 'market', 'brief']) assert.ok(PROGRAMS[name], `${name} 不是程序`);
});
