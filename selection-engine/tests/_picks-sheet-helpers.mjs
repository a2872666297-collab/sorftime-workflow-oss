// _picks-sheet-helpers.mjs — 合并清单测试的共享夹具（不是测试文件，node --test 不会跑它）。
// 由 picks-sheet*.test.mjs 共用；问模型的函数换成假的，所有文件都写进临时目录。
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const IMG = 'https://m.media-amazon.com/images/I/abc123.jpg';
const row = (id, title, extra = {}) => ({
  id,
  title,
  brand: null,
  price: 19.99,
  salesMonthly: 300,
  reviewCount: 50,
  verdict: '可做',
  sources: ['index'],
  pending: [],
  ...extra,
});
const backupRow = (id, title, extra = {}) =>
  row(id, title, {verdict: '待核', pending: ['同类目已选更优的：另一个'], ...extra});
/** 建一轮假的 select.json；extra = 除了 meta 和 picklist 以外要写进去的（比如 markets） */
const makeRun = (root, name, day, rows, meta = {}, extra = {}) => {
  const dir = join(root, name);
  mkdirSync(dir, {recursive: true});
  writeFileSync(
    join(dir, 'select.json'),
    JSON.stringify({meta: {seed: 's1', callsUsed: 20, day, ...meta}, picklist: rows, ...extra}),
  );
  return dir;
};
/** 假的"问模型"：triples 里每一项 [a 里含的字, b 里含的字, 货名] 命中就答"是"，其余一律答"不是"；记下每次被问的候选对 */
const fakeJudge = (triples = []) => {
  const asked = [];
  const run = async (task, input) => {
    assert.equal(task, 'same-goods');
    const pairs = input.pairs.map((p, i) => {
      asked.push(p);
      const hit = triples.find(([x, y]) => p.a.includes(x) && p.b.includes(y));
      return hit ? {id: i + 1, same: true, kind: hit[2]} : {id: i + 1, same: false, kind: ''};
    });
    return {ok: true, value: {pairs}, ms: 1};
  };
  run.asked = asked;
  return run;
};

export {IMG, row, backupRow, makeRun, fakeJudge};
