// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// tests/budget-parse.test.mjs — 从卖家的话里认预算
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cnNumber, parseCapitalUsd, parseTargetMarginPct, CNY_PER_USD} from '../programs/budget-parse.mjs';

test('中文数字能算：一万、三千、五千、两万五', () => {
  assert.equal(cnNumber('一万'), 10000);
  assert.equal(cnNumber('三千'), 3000);
  assert.equal(cnNumber('五千'), 5000);
  assert.equal(cnNumber('两万五'), 25000);
  assert.equal(cnNumber('一百五十'), 150);
});

test('认预算：中文/数字/万/千/美金', () => {
  assert.equal(parseCapitalUsd('我预算一万').usd, 10000);
  assert.equal(parseCapitalUsd('预算 5000 美金').usd, 5000);
  assert.equal(parseCapitalUsd('首批预算 1.5万').usd, 15000);
  assert.equal(parseCapitalUsd('能拿出 3k').usd, 3000);
});

test('人民币按 7.2 折美元，并写明是假设值', () => {
  const r = parseCapitalUsd('手里有五千块');
  assert.equal(r.usd, Math.round(5000 / CNY_PER_USD));
  assert.match(r.currencyNote, /7.2/);
});

test('预算词在数字后也能认（十万块钱人民币的预算）', () => {
  const r = parseCapitalUsd('只有十万块钱人民币的预算');
  assert.equal(r.cny, 100000);
  assert.equal(r.usd, Math.round(100000 / CNY_PER_USD));
  assert.equal(parseCapitalUsd('10万人民币预算').cny, 100000);
  assert.equal(parseCapitalUsd('预算 5000 美金').usd, 5000);
  // 数字前紧跟成本项的词不算卖家预算
  assert.equal(parseCapitalUsd('广告投入 5000 美金'), null);
  assert.equal(parseCapitalUsd('库存 1000 的预算'), null);
  assert.equal(parseCapitalUsd('售价 30 美金预算'), null);
});

test('没有预算语义就不乱认（销量、价格、ASIN 不算预算）', () => {
  assert.equal(parseCapitalUsd('这个品月销 10000'), null);
  assert.equal(parseCapitalUsd('帮我选品'), null);
  assert.equal(parseCapitalUsd('ASIN B0GMFM5TYL'), null);
});

test('目标毛利：要 30%、20 个点、20% 以上都能认', () => {
  assert.equal(parseTargetMarginPct('广告怎么投，我毛利要 30%'), 30);
  assert.equal(parseTargetMarginPct('至少25个点毛利'), 25);
  assert.equal(parseTargetMarginPct('我要20个点毛利'), 20);
  assert.equal(parseTargetMarginPct('毛利率 20% 以上'), 20);
  assert.equal(parseTargetMarginPct('帮我选品'), null);
  assert.equal(parseTargetMarginPct('毛利要 120%'), null, '离谱的数不认');
});
