// tests/blueocean-ad-validation.test.mjs — 广告验证不可用 ≠ 产品不合格；关闭完整广告账要提前说清
// 全部离线：策略函数、报告段落和源码接线检查，不发网络请求、不花积分。
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {adValidationRequirement, adPendingLines} from '../programs/blueocean/report.mjs';

test('英德站：数据源不能验证广告盈利 → 广告缺口写入等级继续，原因码分开，不叫产品不合格', () => {
  for (const [site, label] of [
    ['GB', '英国站'],
    ['DE', '德国站'],
  ]) {
    const v = adValidationRequirement({site, siteLabel: label, adAuditN: 100});
    assert.equal(v.mode, 'source_unsupported');
    assert.equal(v.status, 'pending');
    assert.equal(v.code, 'AD_SOURCE_UNSUPPORTED');
    assert.match(v.reason, /数据源.*没有.*转化率|没有转化率/);
    assert.match(v.reason, /广告盈利能力尚未验证/);
    assert.match(v.reason, /不是产品不合格/);
    assert.match(v.notice, /等级/);
    assert.match(v.notice, /继续按 A\/B\/C\/D 级披露/);
  }
});

test('美国站 --ad-audit=0：运行前说明缺口写进等级继续，主词估算不冒充完整验证', () => {
  const v = adValidationRequirement({site: 'US', siteLabel: '美国站', adAuditN: 0});
  assert.equal(v.mode, 'disabled');
  assert.equal(v.status, 'pending');
  assert.equal(v.code, 'AD_AUDIT_DISABLED');
  assert.match(v.notice, /证据缺口写进候选等级/);
  assert.match(v.notice, /不再停在待人工/);
  assert.match(v.notice, /主词广告估算不能冒充完整广告验证/);
  assert.match(v.reason, /不是产品不合格/);

  assert.equal(adValidationRequirement({site: 'US', adAuditN: 100}).mode, 'required');
  assert.equal(adValidationRequirement({site: 'US', adAuditN: 100}).notice, null);
});

test('报告单列广告缺口：写清已通过层次、缺口与已按等级继续', () => {
  const text = adPendingLines({
    candidates: [
      {
        asin: 'B0ADGB',
        queueReason: '数据源没有转化率',
        adValidation: {
          status: 'pending',
          code: 'AD_SOURCE_UNSUPPORTED',
          reason: '英国站数据源没有广告转化率，广告盈利能力尚未验证（不是产品不合格）',
        },
      },
      {asin: 'B0FINAL'},
    ],
  }).join('\n');
  assert.match(text, /广告证据有缺口/);
  assert.match(text, /已按等级继续/);
  assert.match(text, /B0ADGB/);
  assert.doesNotMatch(text, /B0FINAL/);
  assert.match(text, /市场与供应链核查/);
  assert.match(text, /采购、成本与基础毛利核算/);
  assert.match(text, /广告盈利能力/);
  assert.match(text, /缺口已写进 A\/B\/C\/D 等级/);
  assert.doesNotMatch(text, /不进入最终候选/);
  assert.match(text, /AD_SOURCE_UNSUPPORTED/);
});

test('接线：运行前提醒、adsScreen 待核码、报告单列和候选字段都在主流程里', async () => {
  const main = await readBlueoceanSource();
  const report = await readFile(new URL('../programs/blueocean/run-report.mjs', import.meta.url), 'utf8');
  const src = main + report;
  assert.match(main, /const AD_VALIDATION = adValidationRequirement\(/);
  assert.ok(src.indexOf('const AD_VALIDATION = adValidationRequirement(') < src.indexOf('startRun({'));
  assert.match(src, /console\.warn\(AD_VALIDATION\.notice\)/);
  assert.match(src, /reasonCodes:\s*\[AD_VALIDATION\.code\]/);
  assert.match(src, /p\.adValidation = \{[\s\S]{0,160}?code: AD_VALIDATION\.code/);
  assert.doesNotMatch(src, /广告账没开，经营验证不完整/);
  assert.match(src, /adValidation: c\.adValidation \?\? null/);
  assert.match(src, /adPendingLines\(\{candidates:/);
  assert.match(src, /AD_VALIDATION\.notice/);
});
