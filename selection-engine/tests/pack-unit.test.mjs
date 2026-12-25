// pack-unit.test.mjs — 一组几件 + 报价口径，别再"单件价对整组售价"。
import test from 'node:test';
import assert from 'node:assert/strict';

import {itemsPerPackageFrom, packageCost} from '../economics/pack-unit.mjs';

test('商品属性 Number of Pieces=2 → 一组两件（旧代码漏掉的那个字段）', () => {
  const r = itemsPerPackageFrom({attributes: [{name: 'Number of Pieces', value: '2'}]});
  assert.equal(r.itemsPerPackage, 2);
  assert.equal(r.source, 'attribute');
  assert.match(r.basis, /Number of Pieces/);
});

test('Number of Items / Unit Count / Package Quantity 都认', () => {
  for (const name of ['Number of Items', 'Unit Count', 'Package Quantity']) {
    assert.equal(itemsPerPackageFrom({attributes: [{name, value: '6'}]}).itemsPerPackage, 6, name);
  }
});

test('件数字段冲突：Number of Items=1 但 Number of Packs/Pieces=2 → 取 2 并警告', () => {
  const r = itemsPerPackageFrom({
    attributes: [
      {name: 'Number of Items', value: '1'},
      {name: 'Unit Count', value: '1 Count'},
      {name: 'Number of Packs', value: '2'},
      {name: 'Number of Pieces', value: '2'},
    ],
  });
  assert.equal(r.itemsPerPackage, 2, '洗衣篮一大一小，不能被 Number of Items=1 带偏');
  assert.equal(r.source, 'attribute');
  assert.ok(r.warnings.some((w) => /件数字段冲突/.test(w)));
  assert.equal(r.conflicts.length, 4);
});

test('属性没有就从标题猜，并明确标注是猜的', () => {
  const r = itemsPerPackageFrom({title: 'Quilted Storage Basket, 2 Pack'});
  assert.equal(r.itemsPerPackage, 2);
  assert.equal(r.source, 'title');
  assert.ok(r.warnings.some((w) => /标题猜的/.test(w)));
  assert.equal(itemsPerPackageFrom({title: 'Set of 3 Nesting Baskets'}).itemsPerPackage, 3);
});

test('都没有就按 1 件算，但必须警告（多件装会低算成本）', () => {
  const r = itemsPerPackageFrom({title: 'Fabric Storage Basket'});
  assert.equal(r.itemsPerPackage, 1);
  assert.equal(r.source, 'assumed');
  assert.ok(r.warnings.some((w) => /低算/.test(w)));
});

test('报价口径 piece：单件 20 元 × 2 件 = 一组 40 元；package：一组 34 元不再乘', () => {
  const piece = packageCost({unitPrice: 20, itemsPerPackage: 2, quoteBasis: 'piece'});
  assert.equal(piece.packagePrice, 40);
  assert.equal(piece.perPiecePrice, 20);

  const pack = packageCost({unitPrice: 34, itemsPerPackage: 2, quoteBasis: 'package'});
  assert.equal(pack.packagePrice, 34);
  assert.equal(pack.perPiecePrice, 17);
  assert.match(pack.basis, /不再乘件数/);
});

test('缺价/缺件数返回 ok:false，不填 0', () => {
  assert.equal(packageCost({unitPrice: null, itemsPerPackage: 2}).ok, false);
  assert.equal(packageCost({unitPrice: 20, itemsPerPackage: 0}).ok, false);
});
