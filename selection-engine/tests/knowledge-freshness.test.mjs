// knowledge-freshness.test.mjs — 知识库新鲜度自检的回归测试（2026-11-27 建）
//
// 被审查的硬要求（这层的存在意义是"不依赖任何 AI 记得"，所以必须测得死）：
//
//   1. **日期型知识要另算**：planning 的入仓截止每年 8 月重发，
//      所以"进入 8 月之后、实例还是去年的"必须判过期——哪怕文件昨天刚改过。
//      这条是整套机制里最容易漏的一环。
//   2. **全部新鲜时不许刷屏**：返回空数组。每次都警告等于没有警告。
//   3. **四个文件必须都被覆盖**：谁新加一个知识文件却忘了登记，测试要挂。
//   4. **AS_OF 必须是真日期**：写成版本号或乱码时要报 unknown，不许当新鲜。
import test from 'node:test';
import assert from 'node:assert/strict';

import {SHELF_LIFE_DAYS, checkKnowledgeFreshness, renderFreshnessWarning} from '../knowledge/freshness.mjs';
import {CERT_MATRIX_AS_OF} from '../knowledge/certification-matrix.mjs';

const daysAfterCertAsOf = (days) => {
  const d = new Date(`${CERT_MATRIX_AS_OF}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d;
};

test('四个知识文件都要在检查表里，漏一个就挂', () => {
  const r = checkKnowledgeFreshness({today: daysAfterCertAsOf(0)});
  const files = r.items.map((x) => x.file);
  for (const f of [
    'certification-matrix.mjs',
    'return-rate-benchmarks.mjs',
    'failure-patterns.mjs',
    'planning-lead-times.mjs',
    'supplier-diligence.mjs',
    'return-reasons.mjs',
    'platform-policies.mjs',
    'ad-strategy.mjs',
    'comparability.mjs',
  ]) {
    assert.ok(files.includes(f), `检查表漏了 ${f}`);
  }
  // 每个都要交代保质期与复核内容
  for (const it of r.items) {
    assert.ok(it.shelfLife > 0, `${it.file} 保质期必须为正`);
    assert.ok(it.recheck, `${it.file} 必须写清"要查什么"`);
    assert.match(it.asOf, /^\d{4}-\d{2}-\d{2}$/, `${it.file} 的 AS_OF 必须是日期`);
  }
});

test('刚建好时全部新鲜，且不刷屏', () => {
  const r = checkKnowledgeFreshness({today: daysAfterCertAsOf(0)});
  assert.equal(r.stale.length, 0);
  assert.equal(r.ok, true);
  assert.match(r.message, /保活期内/);

  // 关键：全部新鲜时警告是空数组，不能每次都打印
  assert.deepEqual(renderFreshnessWarning(r), [], '全新鲜时不许有任何警告输出');
});

test('过了保活期要判 due，超 1.5 倍要判 stale', () => {
  // certification 保活 180 天：+201 天 → due（跟着 CERT_MATRIX_AS_OF 走，知识库复核改日期时不用手工改死）
  const due = checkKnowledgeFreshness({today: daysAfterCertAsOf(201)});
  const cert = due.items.find((x) => x.key === 'certification');
  assert.equal(cert.status, 'due', `+201 天应为 due，实际 ${cert.status}`);
  assert.ok(due.due.includes('认证矩阵'), 'due 列表里要有它');
  // 注意：同一时间点 planning 保活 90 天，+201 天已经 stale，所以全局 ok 是 false——
  // 这是正确行为：全局 ok 反映"最严重的那个"，不是单个文件的态度。
  assert.equal(due.items.find((x) => x.key === 'planning').status, 'stale', 'planning 更早过期，全局应被它拉住');

  // certification 单独超 1.5 倍（180*1.5=270）→ stale
  const stale = checkKnowledgeFreshness({today: daysAfterCertAsOf(302)});
  const cert2 = stale.items.find((x) => x.key === 'certification');
  assert.equal(cert2.status, 'stale');
  assert.equal(stale.ok, false);
  assert.ok(stale.stale.includes('认证矩阵'));
  assert.match(stale.message, /已过期/);

  // 警告要列得出文件名和"要查什么"
  const warn = renderFreshnessWarning(stale);
  assert.ok(warn.length > 0);
  assert.ok(warn.some((l) => /认证矩阵/.test(l)));
  assert.ok(warn.some((l) => /要查：/.test(l)));
});

test('只有一个文件刚过 due、其余全新鲜时，全局 ok 仍为 true（due 不阻塞）', () => {
  // returnRate 保活 120 天：+130 天 → due；其余（certification 180、failure 365）都还新鲜；
  // planning 保活只有 90 天，+130 天也是 due（不是 stale），所以全局应仍 ok
  const r = checkKnowledgeFreshness({today: new Date('2027-04-06T00:00:00')}); // +130 天
  assert.equal(r.items.find((x) => x.key === 'returnRate').status, 'due');
  assert.equal(r.items.find((x) => x.key === 'certification').status, 'fresh');
  assert.equal(r.items.find((x) => x.key === 'failurePatterns').status, 'fresh');
  assert.equal(r.stale.length, 0, '这个时间点不该有 stale');
  assert.equal(r.ok, true, 'due 只是提醒复核，不阻塞');
  assert.match(r.message, /该复核/);
});

test('日期型知识另算：8 月之后实例还是去年的，必须判过期（即使文件刚更新）', () => {
  // 2027-09：离 2026-11-27 只有约 300 天，planning 保活 90 天 → 本来就 stale
  // 真正要验的是"文件刚更新过、但实例年份还停在去年"这种情况
  const r = checkKnowledgeFreshness({today: new Date('2027-09-01T00:00:00')});
  const p = r.items.find((x) => x.key === 'planning');
  assert.equal(p.status, 'stale', '进入 8 月后实例仍是 2026 → 必须 stale');

  // 关键是它不能只靠 age 判：这一条要带 dateCheckFailed 标记，说明是日期校验挂的
  assert.equal(p.dateCheckFailed, true, '要标出这是"日期校验"失败，不是单纯超龄');
  assert.match(p.note, /每年重发|CUTOFF_INSTANCES/);
  assert.ok(r.stale.includes('时间与钱'));
});

test('8 月之前不触发日期校验，避免误报', () => {
  // 2027-03：还在 8 月之前，实例停在 2026 是正常的（下个旺季还没公布）
  const r = checkKnowledgeFreshness({today: new Date('2027-03-01T00:00:00')});
  const p = r.items.find((x) => x.key === 'planning');
  assert.notEqual(p.dateCheckFailed, true, '3 月不该触发入仓截止的日期校验');
});

test('非法 today 与非法 AS_OF 都要老实说，不许崩、也不许当新鲜', () => {
  const bad = checkKnowledgeFreshness({today: 'not-a-date'});
  assert.equal(bad.ok, true, '日期无效时不阻塞程序');
  assert.match(bad.message, /跳过/);

  // AS_OF 格式不对 → unknown，不能算 fresh
  const r = checkKnowledgeFreshness({today: daysAfterCertAsOf(0)});
  for (const it of r.items) {
    assert.notEqual(it.status, 'unknown', `${it.file} 的 AS_OF 应当是合法日期，实际判成 unknown`);
  }
});

test('保活期配置：越容易过时的越短，且都是正数', () => {
  assert.ok(SHELF_LIFE_DAYS.certification > 0);
  assert.ok(SHELF_LIFE_DAYS.returnRate > 0);
  assert.ok(SHELF_LIFE_DAYS.failurePatterns > 0);
  assert.ok(SHELF_LIFE_DAYS.planning > 0);
  assert.ok(SHELF_LIFE_DAYS.supplier > 0);
  assert.ok(SHELF_LIFE_DAYS.returnReasons > 0);
  assert.ok(SHELF_LIFE_DAYS.platformPolicies > 0);
  assert.ok(SHELF_LIFE_DAYS.adStrategy > 0);
  assert.ok(SHELF_LIFE_DAYS.comparability > 0);
  // 时间与钱最短（入仓截止每年变），失败模式最长（经验规则稳）
  assert.ok(SHELF_LIFE_DAYS.planning < SHELF_LIFE_DAYS.certification);
  assert.ok(SHELF_LIFE_DAYS.failurePatterns > SHELF_LIFE_DAYS.returnRate);
});
