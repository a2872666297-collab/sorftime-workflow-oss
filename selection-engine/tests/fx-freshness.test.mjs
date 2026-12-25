// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// 汇率新鲜度（2026-12-11 改）：只按实时快照的日期算；没有快照就是"缺"，不是"很久以前"。
// 超过 30 天标"可能过期"，不阻止流程、不改结论。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fxFreshness, FX_STALE_DAYS} from '../economics/config.mjs';
import {clearFxSnapshot} from '../economics/fx-live.mjs';
import {TEST_FX, setFxSnapshot} from './_fx.mjs';

test('汇率提醒：按快照日期算天数，超 30 天算过期', () => {
  setFxSnapshot(TEST_FX); // 快照日期 2026-12-01
  const fresh = fxFreshness(new Date('2026-12-08T00:00:00Z'));
  assert.equal(fresh.live, true);
  assert.equal(fresh.missing, false);
  assert.equal(fresh.asOf, '2026-12-01');
  assert.equal(fresh.stale, false);
  assert.ok(fresh.days <= FX_STALE_DAYS);
  assert.equal(fresh.limitDays, 30);

  const stale = fxFreshness(new Date('2027-02-01T00:00:00Z'));
  assert.equal(stale.stale, true);
  assert.ok(stale.days > FX_STALE_DAYS);
  assert.match(String(stale.days), /^\d+$/);
});

test('汇率提醒：没有实时快照就是"缺"，不拿旧日期冒充', () => {
  clearFxSnapshot();
  try {
    const fx = fxFreshness(new Date('2026-12-08T00:00:00Z'));
    assert.equal(fx.live, false);
    assert.equal(fx.missing, true);
    assert.equal(fx.asOf, null);
    assert.equal(fx.days, null);
  } finally {
    setFxSnapshot(TEST_FX);
  }
});
