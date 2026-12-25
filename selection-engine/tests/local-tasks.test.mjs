// local-tasks.test.mjs — 本地模型通道与三个任务的校验器（全程离线：fetch 是假的，不连本地模型服务，不发 Sorftime 请求）
process.env.SORFTIME_TRACE_PERSIST = '0';
// 这个文件测的是"本地模型不可用"的老行为：云端补做要关掉，否则会在测试里干等作答
process.env.SORFTIME_CLOUD_FALLBACK = 'off';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {startRun} from '../platforms/core/budget.mjs';
import {LOCAL_MODEL, localStats} from '../platforms/core/local.mjs';
import {
  applyProductTags,
  blockedCategories,
  categoryInput,
  categoryRelevance,
  categoryScreen,
  categoryScreenInput,
  htsHeadings,
  htsPick,
  keywordGrouping,
  partitionSupplyOffers,
  productInput,
  productTagging,
  redditInput,
  redditRelevance,
  relatedCategoryNames,
  rivalWord,
  rivalWordInput,
  runTask,
  summarizeRedditRelevance,
  supplyQuery,
  supplyScreen,
  supplyScreenInput,
  taskNames,
} from '../local/tasks.mjs';
import {applyLocalRelevance} from '../analyzers/demand-evidence.mjs';
import {patentUtilityReviewTask} from '../local/tasks.patent-utility.mjs';
import {tempDir} from './_tmpdir.mjs';

const json = (body) => new Response(JSON.stringify(body), {status: 200, headers: {'Content-Type': 'application/json'}});

/** 假的本地模型服务（llama-server OpenAI 兼容）：chats 里依次放每次 /v1/chat/completions 的回复；running=false 模拟本机没开 */
function fakeLocalServer({chats = [], running = true} = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({url: String(url), body: init.body});
    if (String(url).endsWith('/v1/models')) {
      if (!running) throw new Error('connect ECONNREFUSED 127.0.0.1:8081');
      return json({object: 'list', data: [{id: LOCAL_MODEL, object: 'model'}]});
    }
    if (String(url).endsWith('/v1/chat/completions')) {
      const next = chats.shift();
      if (next === undefined) throw new Error('测试没有准备这次 /v1/chat/completions 的回复');
      const content = typeof next === 'function' ? next(JSON.parse(init.body)) : next;
      return json({
        choices: [{index: 0, message: {role: 'assistant', content}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 100, completion_tokens: 20, total_tokens: 120},
      });
    }
    throw new Error(`测试没有准备这个地址：${url}`);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function sandbox() {
  const dir = tempDir('sorftime-local-');
  return {ledger: join(dir, 'ledger.jsonl'), cacheDir: join(dir, 'cache')};
}

const TAG_INPUT = {items: [{id: 1, title: 'Funnlot Hanukkah Stickers, 60 Pcs', category: 'Stickers'}]};
const TAG_OK = JSON.stringify({
  items: [{id: 1, product_type: 'Hanukkah Stickers', is_part_or_accessory: false, is_multipack: false}],
});

test('任务白名单：没登记的任务名直接报错，不碰本地模型', async () => {
  const fetchImpl = fakeLocalServer();
  await assert.rejects(runTask('make-up-task', {}, {fetchImpl, ...sandbox()}), /没有登记的本地任务/);
  assert.equal(fetchImpl.calls.length, 0);
  assert.deepEqual(taskNames().sort(), [
    'blueocean-category-rank',
    'blueocean-reference-rank',
    'blueocean-weight-rank',
    'candidate-rank',
    'category-relevance',
    'category-screen',
    'entry-policy',
    'hts-headings',
    'hts-pick',
    'keyword-grouping',
    'patent-relevance',
    'patent-utility-review',
    'product-tagging',
    'reddit-relevance',
    'rival-word',
    'same-goods',
    'seller-sense',
    'supply-match',
    'supply-query',
    'supply-screen',
  ]);
});

test('搜词对口判定：每个词答对口 / 不对口；编出来的编号、答错的格式丢掉并列出；没答的算没拿到结论', () => {
  const input = rivalWordInput('BOF Heavy Duty Over The Door Hooks, 6 hooks', [
    {
      word: 'towel door hanger',
      results: [
        'Over The Door Hook Towel Rack for Bathroom',
        'Sattiyrch 15 Inch Steel Wreath Hanger for Front Door',
        '',
        'Over the Door Hook 5 Pack, White',
      ],
    },
    {word: 'front door wreath hanger', results: ['Wreath Hanger for Front Door', 'Over the Door Wreath Hook']},
    {word: '', results: ['x']},
  ]);
  assert.deepEqual(
    input.words.map((w) => [w.id, w.word, w.results.length]),
    [
      [1, 'towel door hanger', 3],
      [2, 'front door wreath hanger', 2],
    ],
    '没有词的不进输入；空标题去掉',
  );
  const out = {
    words: [
      {id: 1, onTarget: true, reason: '大半是门后挂钩'},
      {id: 2, onTarget: 'no', reason: 'x'},
      {id: 9, onTarget: true, reason: 'x'},
    ],
  };
  const res = rivalWord.validate(out, input);
  assert.equal(res.ok, true);
  assert.deepEqual(res.value.words, [{id: '1', onTarget: true, reason: '大半是门后挂钩'}]);
  assert.deepEqual(res.value.untagged, ['2']);
  assert.deepEqual(
    res.dropped.map((d) => d.id),
    ['2', '9'],
  );
  // 理由太长截短；没给理由也行
  const fine = rivalWord.validate(
    {
      words: [
        {id: 1, onTarget: false},
        {id: 2, onTarget: true, reason: '一'.repeat(60)},
      ],
    },
    input,
  );
  assert.deepEqual(fine.value.words, [
    {id: '1', onTarget: false, reason: ''},
    {id: '2', onTarget: true, reason: '一'.repeat(40)},
  ]);
  // 一条合格的都没有：整次算没成
  assert.equal(rivalWord.validate({words: [{id: 1, onTarget: 'maybe'}]}, input).ok, false);
  // 提示词里带着线索标题、每个词和搜回来的标题
  const [system, user] = rivalWord.build(input);
  assert.match(system.content, /ON TARGET/);
  assert.match(system.content, /NOT on target/);
  assert.match(system.content, /onTarget=true/);
  const asked = JSON.parse(user.content.split('\n')[0]);
  assert.equal(asked.lead, 'BOF Heavy Duty Over The Door Hooks, 6 hooks');
  assert.equal(asked.words.length, 2);
  assert.equal(asked.words[0].results[0], 'Over The Door Hook Towel Rack for Bathroom');
  assert.equal(rivalWord.count(input), 2);
  assert.equal(rivalWord.count(null), 0);
});

test('产品打标：输出合格就返回，token 是 llama-server 实报数，台账落一行', async () => {
  startRun({label: 'local-test'});
  const {ledger, cacheDir} = sandbox();
  const fetchImpl = fakeLocalServer({chats: [TAG_OK]});
  const res = await runTask('product-tagging', TAG_INPUT, {fetchImpl, ledger, cacheDir});
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 1);
  assert.deepEqual(res.value.items, [
    {id: '1', productType: 'hanukkah stickers', isPartOrAccessory: false, isMultipack: false},
  ]);
  assert.equal(res.promptTokens, 100);
  assert.equal(res.evalTokens, 20);

  const body = JSON.parse(fetchImpl.calls.at(-1).body);
  assert.equal(body.model, LOCAL_MODEL);
  assert.equal(body.stream, false);
  assert.deepEqual(body.response_format, {type: 'json_object'});
  assert.equal(body.temperature, 0);

  const lines = readFileSync(ledger, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.transport, 'local');
  assert.equal(entry.task, 'product-tagging');
  assert.equal(entry.label, 'local-test');
  assert.equal(entry.promptTokens + entry.evalTokens, 120);
  assert.equal(entry.value, undefined);
  assert.equal(localStats().tokens, 120);
});

test('产品打标：标题里没有的品名整条丢弃并列出原因；单复数变体算标题里有的', () => {
  const verdict = productTagging.validate(
    {
      items: [
        {id: 1, product_type: 'Hanukkah Sticker', is_part_or_accessory: false, is_multipack: false},
        {id: 2, product_type: 'Christmas Decorations', is_part_or_accessory: false, is_multipack: false},
        {id: 99, product_type: 'Stickers', is_part_or_accessory: null, is_multipack: null},
      ],
    },
    {
      items: [
        {id: 1, title: 'Funnlot Hanukkah Stickers, 60 Pcs'},
        {id: 2, title: 'Green Shamrock Stickers, 2160 Pcs'},
        {id: 3, title: 'Hallmark Cards'},
      ],
    },
  );
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.value.items, [
    {id: '1', productType: 'hanukkah sticker', isPartOrAccessory: false, isMultipack: false},
  ]);
  assert.deepEqual(verdict.value.untagged, ['3']);
  assert.equal(verdict.dropped.length, 2);
  assert.match(verdict.dropped[0].reason, /标题中没有的词/);
  assert.equal(verdict.dropped[1].reason, 'id 不在输入里');
});

test('输出不是 JSON 时带着错误清单重试，第二次合格就收', async () => {
  const fetchImpl = fakeLocalServer({chats: ['Sure! Here is the answer:', TAG_OK]});
  const res = await runTask('product-tagging', TAG_INPUT, {fetchImpl, ...sandbox()});
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
  assert.equal(res.promptTokens, 200);
  const body = JSON.parse(fetchImpl.calls.at(-1).body);
  assert.match(body.messages.at(-1).content, /输出不是合法 JSON/);
});

test('重试完仍不过：ok=false、value 为空、不写缓存', async () => {
  const bad = JSON.stringify({
    items: [{id: 1, product_type: 'Invented Gadget Pro', is_part_or_accessory: false, is_multipack: false}],
  });
  const {ledger, cacheDir} = sandbox();
  const res = await runTask('product-tagging', TAG_INPUT, {
    fetchImpl: fakeLocalServer({chats: [bad, bad, bad]}),
    ledger,
    cacheDir,
  });
  assert.equal(res.ok, false);
  assert.equal(res.attempts, 3);
  assert.equal(res.value, null);
  assert.match(res.errors.join('\n'), /标题中没有的词/);
  assert.equal(existsSync(cacheDir), false);
  assert.equal(JSON.parse(readFileSync(ledger, 'utf8')).ok, false);
});

test('同样的输入第二次直接读缓存，不再推理', async () => {
  const {ledger, cacheDir} = sandbox();
  const fetchImpl = fakeLocalServer({chats: [TAG_OK]});
  const first = await runTask('product-tagging', TAG_INPUT, {fetchImpl, ledger, cacheDir});
  const second = await runTask('product-tagging', TAG_INPUT, {fetchImpl, ledger, cacheDir});
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(second.ok, true);
  assert.deepEqual(second.value, first.value);
  assert.equal(fetchImpl.calls.filter((c) => c.url.endsWith('/v1/chat/completions')).length, 1);
});

test('本机没开本地模型：如实返回 available=false，不缓存', async () => {
  const {ledger, cacheDir} = sandbox();
  const res = await runTask('product-tagging', TAG_INPUT, {
    fetchImpl: fakeLocalServer({running: false}),
    ledger,
    cacheDir,
  });
  assert.equal(res.ok, false);
  assert.equal(res.available, false);
  assert.match(res.reason, /本机本地模型不可用/);
  assert.equal(existsSync(cacheDir), false);
  assert.equal(JSON.parse(readFileSync(ledger, 'utf8')).available, false);
});

test('服务在但没有默认模型：如实说明缺模型（不是连不上），不缓存', async () => {
  const {ledger, cacheDir} = sandbox();
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/v1/models')) return json({object: 'list', data: [{id: 'other-model'}]});
    throw new Error(`不应发其他请求：${url}`);
  };
  const res = await runTask('product-tagging', TAG_INPUT, {fetchImpl, ledger, cacheDir});
  assert.equal(res.ok, false);
  assert.equal(res.available, false);
  assert.match(res.reason, /本地模型服务（llama-server）里没有/);
  assert.ok(res.reason.includes(LOCAL_MODEL));
  assert.equal(existsSync(cacheDir), false);
});

test('输出被截断（finish_reason=length）：报「输出被截断，不是完整的 JSON」', async () => {
  const {ledger, cacheDir} = sandbox();
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/v1/models')) return json({object: 'list', data: [{id: LOCAL_MODEL}]});
    if (String(url).endsWith('/v1/chat/completions'))
      return json({
        choices: [{index: 0, message: {role: 'assistant', content: '{"items":[{"id":1'}, finish_reason: 'length'}],
        usage: {prompt_tokens: 100, completion_tokens: 20},
      });
    throw new Error(`测试没有准备这个地址：${url}`);
  };
  const res = await runTask('product-tagging', TAG_INPUT, {fetchImpl, ledger, cacheDir, retries: 0});
  assert.equal(res.ok, false);
  assert.match(res.errors.join(' '), /输出被截断，不是完整的 JSON/);
});

test('离线闸：设了 SORFTIME_LOCAL_DISABLED 又不给 fetchImpl 时，连本地模型端口都不探', async () => {
  // 这条防的是"本机恰好开着本地模型服务"：光隔离台账挡不住真推理，离线测试会变成真调用。
  // 自己注入 fetchImpl 的测试不受影响（那就是假本地模型服务的用法）。
  // 本文件没走 _offline.mjs（静态 import 早于它设环境变量），所以这里自己设、自己还原。
  const before = process.env.SORFTIME_LOCAL_DISABLED;
  process.env.SORFTIME_LOCAL_DISABLED = '1';
  try {
    startRun({label: 'local-offline-gate'});
    const {ledger, cacheDir} = sandbox();
    const res = await runTask('product-tagging', TAG_INPUT, {ledger, cacheDir});
    assert.equal(res.ok, false);
    assert.equal(res.available, false);
    assert.match(res.reason, /离线模式/);
    assert.equal(existsSync(cacheDir), false);
  } finally {
    if (before === undefined) delete process.env.SORFTIME_LOCAL_DISABLED;
    else process.env.SORFTIME_LOCAL_DISABLED = before;
  }
});

test('演练模式不调用本地模型', async () => {
  startRun({label: 'local-dry', dryRun: true});
  const fetchImpl = fakeLocalServer();
  const res = await runTask('product-tagging', TAG_INPUT, {fetchImpl, ...sandbox()});
  assert.equal(res.dryRun, true);
  assert.equal(res.ok, false);
  assert.equal(fetchImpl.calls.length, 0);
  startRun({label: 'local-test'});
});

test('关键词分组：编出来的词和重复的词单独丢弃，覆盖率如实报', () => {
  const verdict = keywordGrouping.validate(
    {
      groups: [
        {intent: 'core', name: '核心词', keywords: ['storage organizer', 'desk organizer', 'made up word']},
        {intent: 'scene', name: '使用场景', keywords: ['kitchen storage', 'Desk Organizer']},
        {intent: 'wrong', name: '乱写的', keywords: ['shelf organizer']},
      ],
    },
    {keywords: ['storage organizer', 'desk organizer', 'kitchen storage', 'shelf organizer']},
  );
  assert.equal(verdict.ok, true);
  assert.deepEqual(
    verdict.value.groups.map((g) => g.keywords),
    [['storage organizer', 'desk organizer'], ['kitchen storage']],
  );
  assert.deepEqual(verdict.value.unassigned, ['shelf organizer']);
  assert.equal(verdict.value.coverage, 0.75);
  assert.equal(verdict.dropped.length, 3);
});

test('短编号进、按位置贴回：没打上标的行拿不到标签', () => {
  const rows = [
    {asin: 'B09J61FZM4', title: 'Hallmark Valentine Cards'},
    {asin: 'B07W52C7LG', title: 'Pole Sock'},
    {asin: 'B01FXE76WM', title: 'Leather Palm Gloves'},
  ];
  const input = productInput(rows);
  assert.deepEqual(
    input.items.map((x) => x.id),
    [1, 2, 3],
  );
  const tagged = applyProductTags(rows, {
    value: {
      items: [
        {id: '1', productType: 'valentine cards'},
        {id: '3', productType: 'leather palm gloves'},
      ],
    },
  });
  assert.equal(tagged[0].tag.productType, 'valentine cards');
  assert.equal(tagged[1].tag, null);
  assert.equal(tagged[2].asin, 'B01FXE76WM');
  assert.equal(tagged[2].tag.productType, 'leather palm gloves');
});

// ---------------------------------------------------------------- Reddit 相关性（2026-11-27）

const REDDIT_POSTS = [
  {id: '2026abc', summary: 'Looking for a quilted laundry basket that actually holds shape — recommendations?'},
  {id: '2026def', summary: 'My quilted laundry basket fell apart after two months, the lining ripped.'},
  {id: '2026ghi', summary: 'Quilted jackets are back this season, here is my collection.'},
];

test('Reddit 输入：编号是位置不是 reddit_id，没正文的行先滤掉再编号', () => {
  const input = redditInput([...REDDIT_POSTS, {id: '2026jkl', summary: '   '}], 'quilted laundry basket');
  assert.equal(input.product, 'quilted laundry basket');
  // 空白正文被滤掉，编号从 1 连续排，不留空号——留空号模型会自己重排，回来全被判"id 不在输入里"
  assert.deepEqual(
    input.posts.map((p) => p.id),
    [1, 2, 3],
  );
  assert.ok(!JSON.stringify(input).includes('2026abc'), '不许把 reddit_id 交给模型，它会抄错');
});

test('Reddit 相关性：只数"求购 + 在用"，只是提到或无关一律不算需求证据', () => {
  const out = JSON.stringify({
    items: [
      {id: 1, verdict: 'demand', reason: '在问买哪个洗衣篮'},
      {id: 2, verdict: 'usage', reason: '自述用了两个月坏掉'},
      {id: 3, verdict: 'unrelated', reason: '说的是绗缝外套'},
    ],
  });
  const verdict = redditRelevance.validate(JSON.parse(out), redditInput(REDDIT_POSTS, 'quilted basket'));
  assert.equal(verdict.ok, true);
  const summary = summarizeRedditRelevance({value: verdict.value});
  assert.equal(summary.judged, 3);
  assert.equal(summary.demand, 1);
  assert.equal(summary.usage, 1);
  assert.equal(summary.weak, 1);
  // 关键口径：真实需求 = 求购 + 在用，mention / unrelated 不进这个数
  assert.equal(summary.evidence, 2);
  assert.match(summary.note, /不是平台标注/);
});

test('Reddit 相关性校验器：乱写的 verdict / 不存在的 id / 超长理由都单独丢弃', () => {
  const verdict = redditRelevance.validate(
    {
      items: [
        {id: 1, verdict: 'maybe', reason: '随口判的'},
        {id: 99, verdict: 'demand', reason: '没有这条'},
        {id: 2, verdict: 'usage', reason: '理由'.repeat(40)},
        {id: 3, verdict: 'unrelated', reason: '说的是绗缝外套'},
        {id: 3, verdict: 'demand', reason: '重复的 id'},
      ],
    },
    redditInput(REDDIT_POSTS, 'quilted basket'),
  );
  assert.equal(verdict.ok, true);
  assert.equal(verdict.value.items.length, 1);
  assert.equal(verdict.value.items[0].verdict, 'unrelated');
  assert.equal(verdict.dropped.length, 4);
});

test('Reddit 相关性：本地判完要把结论写回 relevanceVerdict，判不出就原样退回词口径', () => {
  const analysis = {
    ok: true,
    total: 10,
    relevanceVerdict: '严口径 0 条：命中的 10 条都只沾一个词',
    relevant: {loose: 10, strict: 0},
  };
  const withLocal = applyLocalRelevance(analysis, {ok: true, judged: 4, demand: 1, usage: 1, weak: 2, evidence: 2});
  assert.match(withLocal.relevanceVerdict, /真实购买\/使用 2 条/);
  assert.match(withLocal.relevanceVerdict, /求购 1 \/ 在用 1/);
  assert.equal(withLocal.relevanceVerdict.includes('严口径'), false, '本地判过了就别再拿词口径搪塞');

  // 本地模型没装 / 输出过不了校验：原样返回，不能标记成已判
  const untouched = applyLocalRelevance(analysis, {ok: false});
  assert.equal(untouched.relevanceVerdict, analysis.relevanceVerdict);
  assert.equal(untouched.localRelevance, undefined);
});

test('Reddit 相关性：一条都没判成真实需求时，结论要明确说"不能当需求证据"', () => {
  const analysis = {ok: true, total: 10, relevanceVerdict: '严口径 10 条：需人工读样本确认'};
  const out = applyLocalRelevance(analysis, {ok: true, judged: 10, demand: 0, usage: 0, weak: 10, evidence: 0});
  assert.match(out.relevanceVerdict, /不能当需求证据/);
  assert.match(out.relevanceVerdict, /10 条都只沾字面/);
});

// ---------------------------------------------------------------- 类目相关性（2026-11-27）

test('类目输入：空名字先滤掉再编号，贴回按 input 认不按裸数组认', () => {
  const input = categoryInput('desk organizer', ['Statues & Figurines', '  ', 'Wrenches', 'Desk Organizers']);
  assert.deepEqual(
    input.categories.map((c) => c.id),
    [1, 2, 3],
  );
  const res = {
    value: {
      items: [
        {id: 1, related: false, reason: '摆件，不是收纳'},
        {id: 2, related: false, reason: '扳手'},
        {id: 3, related: true, reason: '桌面收纳本体'},
      ],
    },
  };
  // 认 input 里的编号表：按裸 names 数组贴回会因为空名字错位，把"扳手"当成"桌面收纳"
  assert.deepEqual([...relatedCategoryNames(res, input)], ['Desk Organizers']);
});

test('类目相关性校验器：related 只能是布尔值，理由不能空', () => {
  const input = categoryInput('desk organizer', ['Wrenches', 'Desk Organizers', 'Statues & Figurines']);
  const verdict = categoryRelevance.validate(
    {
      items: [
        {id: 1, related: 'yes', reason: '写了字符串'},
        {id: 2, related: true, reason: ''},
        {id: 3, related: false, reason: '摆件，不是收纳'},
      ],
    },
    input,
  );
  assert.equal(verdict.ok, true);
  assert.equal(verdict.value.items.length, 1);
  assert.equal(verdict.value.items[0].related, false);
  assert.equal(verdict.dropped.length, 2);
});

// ---------------------------------------------------------------- 美国 HTS 税号两步归类（2026-12-02）

test('hts-headings 校验器：只认 01–97 章的 4 位品目，拒绝 98/99 特殊章和乱码', () => {
  const ok = htsHeadings.validate({reason: '不锈钢碗归 7323', headings: ['7323.93', '9903', '7323', '3924']});
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.headings, ['7323', '3924'], '去重、截 4 位、踢掉 99 章');
  assert.equal(ok.dropped.length, 1);

  assert.equal(htsHeadings.validate({reason: '特殊章', headings: ['9903', '9801']}).ok, false, '全是非法章就失败');
  assert.equal(htsHeadings.validate({reason: '', headings: ['7323']}).ok, false, '理由不能为空');
});

test('hts-pick 校验器：只能在输入 candidates 里选 id（或 null），不许编税号', () => {
  const input = {
    product: {title: 'Stainless Steel Pet Bowl'},
    headings: [{heading: '7323', description: 'Table, kitchen or other household articles, of iron or steel'}],
    candidates: [
      {id: 1, hts: '7323.92.00', desc: 'Of cast iron, enameled'},
      {id: 2, hts: '7323.93.00', desc: 'Of stainless steel'},
    ],
  };
  const ok = htsPick.validate({reason: '不锈钢材质日用碗', id: 2}, input);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.id, 2);
  assert.equal(ok.value.hts, '7323.93.00', 'hts 由程序按 id 反查，不让模型抄');

  const none = htsPick.validate({reason: '材质与品目都不符', id: null}, input);
  assert.equal(none.ok, true);
  assert.equal(none.value.id, null);
  assert.equal(none.value.hts, null);

  assert.equal(htsPick.validate({reason: '编了个 99 号', id: 99}, input).ok, false);
  assert.equal(htsPick.validate({reason: '给了字符串', id: '2'}, input).ok, false);
  assert.equal(htsPick.validate({reason: '', id: 2}, input).ok, false);
});

test('category-screen 校验器：block 必须是布尔值，reason 1–40 字，blockedCategories 按输入编号贴回', () => {
  const input = categoryScreenInput(['Walkie Talkies', '  ', 'Yarn Storage', 'Laser Pointers']);
  assert.deepEqual(
    input.categories.map((c) => c.id),
    [1, 2, 3],
  );
  const verdict = categoryScreen.validate(
    {
      items: [
        {id: 1, reason: '无线电子设备', block: true},
        {id: 2, reason: '手工收纳用品', block: false},
        {id: 3, reason: '激光设备', block: 'yes'},
        {id: 99, reason: '编的id', block: true},
      ],
    },
    input,
  );
  assert.equal(verdict.ok, true);
  assert.equal(verdict.value.items.length, 2);
  assert.equal(verdict.dropped.length, 2);
  const blocked = blockedCategories(verdict, input);
  assert.equal(blocked.get('Walkie Talkies'), '无线电子设备');
  assert.equal(blocked.has('Yarn Storage'), false);
});

test('supply-query 校验器：只认含至少 2 个汉字的中文搜词，去重限 2 条，拒绝纯英文与空理由', () => {
  const ok = supplyQuery.validate({
    reason: '提取核心材质与品类',
    queries: ['木质毛线碗', 'wooden bowl', '木质毛线碗', '猫咪毛线碗', '多余第三词'],
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.queries, ['木质毛线碗', '猫咪毛线碗']);
  assert.equal(ok.dropped.length, 1);

  assert.equal(supplyQuery.validate({reason: '纯英文', queries: ['yarn bowl']}).ok, false);
  assert.equal(supplyQuery.validate({reason: '', queries: ['木质毛线碗']}).ok, false);
});

test('supply-query 校验器：queries 写成字符串也按分隔符拆开收；纯英文仍拒', () => {
  const one = supplyQuery.validate({reason: '杯垫', queries: '杯垫'});
  assert.equal(one.ok, true);
  assert.deepEqual(one.value.queries, ['杯垫']);

  const two = supplyQuery.validate({reason: '杯垫', queries: '杯垫、书本杯垫'});
  assert.equal(two.ok, true);
  assert.deepEqual(two.value.queries, ['杯垫', '书本杯垫']);

  assert.equal(supplyQuery.validate({reason: '纯英文', queries: 'yarn bowl'}).ok, false);

  const jsonText = supplyQuery.validate({reason: '杯垫', queries: '["杯垫","杯垫套装"]'});
  assert.equal(jsonText.ok, true);
  assert.deepEqual(jsonText.value.queries, ['杯垫', '杯垫套装']);

  const lines = supplyQuery.validate({reason: '杯垫', queries: '杯垫\n书本杯垫'});
  assert.equal(lines.ok, true);
  assert.deepEqual(lines.value.queries, ['杯垫', '书本杯垫']);

  assert.equal(supplyQuery.validate({reason: '杯垫', queries: '["杯垫'}).ok, false, '解不开的数组字符串不能当搜词');
  assert.equal(supplyQuery.validate({reason: '杯垫', queries: ['[杯垫]']}).ok, false, '带括号引号的原文不能当搜词');
});

test('supply-screen 校验器：查前批量筛同款，partitionSupplyOffers 严格按编号分流且不放行未判项', () => {
  const rawOffers = [
    {productId: 'p1', title: '家用猫碗塑料碗宠物食盆', listedPrice: 0.5},
    {productId: 'p2', title: '精美圆形毛线木碗 木质毛线碗', listedPrice: 23},
    {productId: 'p3', title: '   ', listedPrice: 0},
    {productId: 'p4', title: '毛线碗塑料编织收纳', listedPrice: 5},
  ];
  const input = supplyScreenInput('Wooden Cat Yarn Bowl', rawOffers, {category: 'Yarn Storage'});
  assert.deepEqual(
    input.offers.map((o) => o.id),
    [1, 2, 4],
    '空标题不发给模型但原位编号保留不串位',
  );
  const verdict = supplyScreen.validate(
    {
      items: [
        {id: 1, reason: '塑料宠物猫食盆不符', same: false},
        {id: 2, reason: '木质毛线碗材质品类一致', same: true},
        {id: 4, reason: '塑料材质不符', same: 'no'},
      ],
    },
    input,
  );
  assert.equal(verdict.ok, true);
  assert.equal(verdict.dropped.length, 1);
  const {matched, rejected} = partitionSupplyOffers(verdict, rawOffers, input);
  assert.deepEqual(
    matched.map((x) => x.productId),
    ['p2'],
  );
  assert.equal(matched[0].matchReason, '木质毛线碗材质品类一致');
  assert.deepEqual(
    rejected.map((x) => x.productId),
    ['p1', 'p3', 'p4'],
  );
});

test('类目相关性校验器：同一个 id 只认第一次，第一次不合格也不给第二次机会', () => {
  const input = categoryInput('desk organizer', ['Wrenches']);
  const verdict = categoryRelevance.validate(
    {
      items: [
        {id: 1, related: 'yes', reason: '先写了个非布尔'},
        {id: 1, related: false, reason: '补一个合格的'},
      ],
    },
    input,
  );
  // 全被丢弃 → 整条判定失败，让调用方退回正则口径，而不是挑一条顺眼的用。
  // 失败分支不带 dropped（校验器的既有约定），原因在 errors 里，askLocal 拿它拼重试提示
  assert.equal(verdict.ok, false);
  assert.equal(verdict.value, undefined);
  assert.match(verdict.errors[0], /没有一条输出通过校验/);
  assert.equal(verdict.errors.length, 3, '第 2 条是"同一个 id 出现了两次"');
});

test('本地模型重复守卫 HTTP 500（token repeat limit）：改用 temperature 0.2 重发一次并成功记入结果', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({url: String(url), body: init.body ? JSON.parse(init.body) : null});
    if (String(url).endsWith('/v1/models')) return json({object: 'list', data: [{id: LOCAL_MODEL}]});
    if (String(url).endsWith('/v1/chat/completions')) {
      if (calls.filter((c) => c.url.endsWith('/v1/chat/completions')).length === 1)
        return new Response(JSON.stringify({error: 'prediction aborted, token repeat limit reached'}), {
          status: 500,
          headers: {'Content-Type': 'application/json'},
        });
      return json({
        choices: [{index: 0, message: {role: 'assistant', content: TAG_OK}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 100, completion_tokens: 20, total_tokens: 120},
      });
    }
    throw new Error(`测试没有准备这个地址：${url}`);
  };
  const res = await runTask('product-tagging', TAG_INPUT, {fetchImpl, ...sandbox(), useCache: false});
  assert.equal(res.ok, true);
  const chats = calls.filter((c) => c.url.endsWith('/v1/chat/completions'));
  assert.equal(chats.length, 2, '第一次贪心中止，第二次重发');
  assert.equal(chats[0].body.temperature, 0);
  assert.equal(chats[1].body.temperature, 0.2);
  assert.equal(res.value.items[0].productType, 'hanukkah stickers');
});

test('patent-utility-review：只认三档+0到1置信度+理由；支持 no_corresponding_features 自动结论', () => {
  const input = {
    product: {title: 'Storage bin', attributes: ['Closure Type: Latch']},
    patents: [{id: 'US1', no: 'US1', claimText: 'A ring having internal threads and a seal'}],
  };
  const good = patentUtilityReviewTask.validate(
    {
      items: [
        {
          id: 'US1',
          verdict: 'no_corresponding_features',
          confidence: '0.93',
          reason: '商品是卡扣盖，无螺纹环',
          matching_features: ['储物箱'],
          missing_features: ['内螺纹环'],
        },
      ],
    },
    input,
  );
  assert.equal(good.ok, true);
  assert.equal(good.value.items[0].confidence, 0.93);
  assert.equal(good.value.items[0].source, 'auto');
  assert.equal(good.value.items[0].verdict, 'no_corresponding_features');
  assert.deepEqual(good.value.items[0].missingFeatures, ['内螺纹环']);
  const bad = patentUtilityReviewTask.validate(
    {items: [{id: 'US1', verdict: 'unknown', confidence: 2, reason: ''}]},
    input,
  );
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /没有一条输出通过校验/);
  const noMissing = patentUtilityReviewTask.validate(
    {
      items: [
        {
          id: 'US1',
          verdict: 'no_corresponding_features',
          confidence: 0.9,
          reason: '没有螺纹环',
          matching_features: ['储物箱'],
          missing_features: [],
        },
      ],
    },
    input,
  );
  assert.equal(noMissing.ok, false, 'no_corresponding 必须列出至少一条对不上的必要特征');
});

test('本地模型重复守卫重发也失败时：如实返回 HTTP 500 错误，不伪成功', async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/v1/models')) return json({object: 'list', data: [{id: LOCAL_MODEL}]});
    if (String(url).endsWith('/v1/chat/completions'))
      return new Response(JSON.stringify({error: 'prediction aborted, token repeat limit reached'}), {
        status: 500,
        headers: {'Content-Type': 'application/json'},
      });
    throw new Error(`测试没有准备这个地址：${url}`);
  };
  const res = await runTask('product-tagging', TAG_INPUT, {fetchImpl, ...sandbox(), useCache: false});
  assert.equal(res.ok, false);
  assert.match(res.errors.join(' '), /HTTP 500.*token repeat limit/);
});
