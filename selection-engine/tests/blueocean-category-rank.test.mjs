import test from 'node:test';
import assert from 'node:assert/strict';
import {blueoceanCategoryRank, blueoceanCategoryRankInput} from '../local/tasks.mjs';

test('类目预排只认输入 id：漏排补末尾、编造 id 丢弃，理由不超 40 字', () => {
  const cats = [
    {name: 'Storage Baskets', words: new Set(['storage', 'basket']), hits: 8, rows: [{title: 'Small woven basket'}]},
    {name: 'Desk Organizers', words: new Set(['office']), hits: 6, rows: [{title: 'Wooden pen holder'}]},
  ];
  const input = blueoceanCategoryRankInput(cats, {want: 1});
  assert.equal(input.rows.length, 2);
  assert.equal(input.rows[0].source_words[0], 'storage');
  assert.equal(input.rows[0].word_count, 2, '方向词数要带进类目预排输入（粗排/模型都能看）');
  const r = blueoceanCategoryRank.validate(
    {
      order: [2, 99],
      items: [
        {id: 2, reason: '通用小件，适合先查'},
        {id: 99, reason: '编的'},
      ],
    },
    input,
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.order, ['2', '1']);
  assert.deepEqual(r.value.notes, {2: '通用小件，适合先查'});
  assert.equal(r.dropped.length, 1);
  assert.equal(blueoceanCategoryRank.validate({order: [99]}, input).ok, false);
});
