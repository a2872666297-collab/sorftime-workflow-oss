// tests/certification-render.test.mjs — 认证矩阵 certGate 拆开后，dive / market 报告的字要跟着变
//
// 家纺只命中 FTC 标签（certGate:false）时，不能写成“合规与认证”“问检测机构”；
// 真服装（16 CFR 1610 如适用）仍出认证，并把 FTC 标签单列为“标签义务（不是认证）”。
import test from 'node:test';
import assert from 'node:assert/strict';
import {assessCertification} from '../knowledge/certification-matrix.mjs';
import {buildDossier, renderDossierMarkdown} from '../economics/cost-stack.mjs';
import {RENDER} from '../programs/market/report.mjs';

const diveMd = (title) => {
  const d = buildDossier({product: {id: 'B0TEST', title, price: 39, currency: 'USD'}, lines: {}});
  d.certification = assessCertification({title});
  return renderDossierMarkdown(d);
};

const marketMd = (term, categoryName) =>
  RENDER.category({
    term,
    platform: 'amazon',
    site: 'US',
    notes: [],
    category: {name: categoryName, id: '1'},
    market: {currency: 'USD'},
    candidates: [],
    rows: [],
    excluded: [],
    competition: null,
  });

test('深挖报告：家纺只命中标签线时写合规标签提醒，不写认证/检测机构', () => {
  const md = diveMd('Wool Blanket');
  assert.match(md, /合规标签提醒/);
  assert.match(md, /标签义务，不是认证/);
  assert.doesNotMatch(md, /合规与认证/);
  assert.doesNotMatch(md, /周期与费用要问检测机构/);
});

test('深挖报告：真服装仍写合规与认证，FTC 标签单列不混进 requires', () => {
  const md = diveMd('Cotton T-Shirt for Men');
  assert.match(md, /合规与认证/);
  assert.match(md, /服装用纺织品（阻燃测试，如适用）/);
  assert.match(md, /标签义务（不是认证）：FTC 纤维成分与产地标签/);
  assert.match(md, /周期与费用要问检测机构/);
});

test('类目体检报告：家纺标签只走标签提醒，服装仍出认证并单列标签义务', () => {
  const blanket = marketMd('Wool Blanket', 'Bed Throws');
  assert.match(blanket, /家纺\/家居纺织品（标签提醒）/);
  assert.match(blanket, /标签义务不是认证/);
  assert.doesNotMatch(blanket, /周期与费用问检测机构/);

  const tee = marketMd('Cotton T-Shirt for Men', 'Apparel');
  assert.match(tee, /服装用纺织品（阻燃测试，如适用）/);
  assert.match(tee, /标签义务（不是认证）：FTC 纤维成分与产地标签/);
  assert.match(tee, /周期与费用问检测机构/);
});
