// seller-sense.test.mjs — 中国卖家常识闸（本地模型任务 + 流程里的闸）全程离线：fetch 是假的，不连本地模型服务，不发 Sorftime 请求
import './_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {LOCAL_MODEL} from '../platforms/core/local.mjs';
import {SELLER_SENSE_ALWAYS, SELLER_SENSE_CODES, sellerSense, sellerSenseInput, taskNames} from '../local/tasks.mjs';
import {applySellerSense, sellerSenseGate, sellerSenseSummary} from '../programs/select/flow.mjs';
import {tempDir} from './_tmpdir.mjs';

const json = (body) => new Response(JSON.stringify(body), {status: 200, headers: {'Content-Type': 'application/json'}});

test('任务登记在白名单里，原因码和"任何画像都拦"的那几组对得上关键词层的口径', () => {
  assert.ok(taskNames().includes('seller-sense'));
  assert.equal(SELLER_SENSE_CODES.length, 11);
  assert.deepEqual([...SELLER_SENSE_ALWAYS].sort(), ['self-defense', 'tobacco-vape', 'used-refurb', 'weapon']);
});

test('校验器：理由写成英文、写长了只截断不丢行；原因码或结论不合法才丢', () => {
  const input = sellerSenseInput([
    {id: 'a', title: 'AR-15 Magazine'},
    {id: 'b', title: 'Hot Glue Gun'},
    {id: 'c', title: 'Stun Gun'},
    {id: 'd', title: 'Desk Organizer'},
  ]);
  const out = sellerSense.validate(
    {
      items: [
        {
          id: 1,
          reason: 'Gun magazine, prohibited on Amazon and restricted for export',
          code: 'weapon',
          verdict: 'veto',
        },
        {id: 2, reason: '热熔胶枪', code: 'gun', verdict: 'check'},
        {id: 3, reason: '', code: 'self-defense', verdict: 'veto'},
        {id: 4, reason: '普通收纳', code: 'none', verdict: 'flag'},
      ],
    },
    input,
  );
  assert.equal(out.ok, true);
  assert.deepEqual(
    out.value.items.map((x) => [x.code, x.verdict]),
    [
      ['weapon', 'veto'],
      ['self-defense', 'veto'],
    ],
  );
  assert.equal(out.value.items[0].reason.length, 40, '英文长理由截断到 40 字');
  assert.equal(out.value.items[1].reason, '防身警械', '没写理由就用原因码的中文标签');
  assert.deepEqual(
    out.dropped.map((d) => d.id),
    ['2', '4'],
    '原因码不合法的、结论词不合法的，整条丢',
  );
});

test('校验器：pass 必须配 none，veto / check 不能配 none', () => {
  const input = sellerSenseInput([
    {id: 'a', title: 'x'},
    {id: 'b', title: 'y'},
  ]);
  const out = sellerSense.validate(
    {
      items: [
        {id: 1, reason: '普通货', code: 'weapon', verdict: 'pass'},
        {id: 2, reason: 'x', code: 'none', verdict: 'veto'},
      ],
    },
    input,
  );
  assert.equal(out.ok, false);
  assert.match(out.errors.join('；'), /pass 的 code 必须是 none/);
  assert.match(out.errors.join('；'), /veto \/ check 的 code 不能是 none/);
});

test('复审：结论没变就不算改判（模型偶尔把 changed 一律写 true）', () => {
  const first = new Map([
    ['a', {code: 'gun-gear', verdict: 'check'}],
    ['b', {code: 'none', verdict: 'pass'}],
  ]);
  const input = sellerSenseInput(
    [
      {id: 'a', title: 'Holster'},
      {id: 'b', title: 'Magnetic Door Organizer'},
    ],
    {first},
  );
  assert.deepEqual(input.items[0].first, {code: 'gun-gear', verdict: 'check'});
  assert.equal(input.items[1].first.code, 'none');
  const out = sellerSense.validate(
    {
      items: [
        {id: 1, reason: '枪套', code: 'gun-gear', verdict: 'check', changed: true},
        {id: 2, reason: '磁吸门挂', code: 'freight-sensitive', verdict: 'check', changed: true},
      ],
    },
    input,
  );
  assert.deepEqual(
    out.value.items.map((x) => x.changed),
    [false, true],
  );
});

test('提示词：要求用简体中文写理由、放在最前面；复审那一遍另带复审指令', () => {
  const input = sellerSenseInput([{id: 'a', title: 'x'}]);
  const [sys] = sellerSense.build(input);
  assert.match(sys.content, /simplified Chinese/);
  assert.match(sys.content, /"reason" FIRST/);
  assert.match(sellerSense.build({...input, review: true})[0].content, /You are now the reviewer/);
});

test('闸：模型漏答的行单独补问一次；结论按行 id 对回去；每一行落台账', async () => {
  const dir = tempDir('seller-sense-');
  const ledger = join(dir, 'seller-lens-ledger.jsonl');
  const rows = [
    {id: 'A', title: 'Shoulder Holster for Men 1911', brand: 'Agorizeo'},
    {id: 'B', title: 'Drawer Organizers Bamboo'},
    {id: 'C', title: 'Vape Pen Battery'},
    {id: 'D', title: 'Wall Hooks 12 Pack'},
  ];
  const seen = [];
  const run = async (name, input, opts) => {
    assert.equal(name, 'seller-sense');
    seen.push({items: input.items.length, review: Boolean(opts?.label)});
    // 第一次只答前两条（后两条漏答）；补问时全答
    const answered = input.items.length === 4 ? input.items.slice(0, 2) : input.items;
    return {
      ok: true,
      ms: 1,
      promptTokens: 50,
      evalTokens: 10,
      value: {
        items: answered.map((it) => ({
          id: it.id,
          reason: it.title.includes('Holster') ? '枪套' : '普货',
          code: it.title.includes('Holster') ? 'gun-gear' : 'none',
          verdict: it.title.includes('Holster') ? 'check' : 'pass',
        })),
      },
    };
  };
  const gate = await sellerSenseGate(rows, {run, review: false, ledger, category: 'Gun Holsters'});
  assert.deepEqual(
    seen,
    [
      {items: 4, review: false},
      {items: 2, review: false},
    ],
    '漏答的 2 条补问一次',
  );
  assert.equal(gate.stats.judged, 4);
  assert.equal(gate.stats.untagged, 0);
  assert.deepEqual(gate.byId.get('A'), {
    code: 'gun-gear',
    verdict: 'check',
    reason: '枪套',
    first: {code: 'gun-gear', verdict: 'check'},
    changed: false,
  });
  assert.equal(gate.byId.get('B').verdict, 'pass');
  assert.equal(existsSync(ledger), true);
  const lines = readFileSync(ledger, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  assert.equal(lines[0].category, 'Gun Holsters');
  assert.deepEqual(lines[0].keywordVeto, ['涉枪周边'], '关键词当时拦没拦一起记');
});

test('闸：某一块没跑成（偶发服务器错误）只记下这一块，后面的块接着判；本地模型没开才整层停下、不拦任何品', async () => {
  const rows = Array.from({length: 6}, (_, i) => ({id: `R${i + 1}`, title: `Item ${i + 1}`}));
  const run = async (name, input) =>
    input.items[0].title === 'Item 1'
      ? {ok: false, errors: ['本地模型调用失败：HTTP 500'], ms: 1}
      : {
          ok: true,
          ms: 1,
          value: {items: input.items.map((it) => ({id: it.id, reason: '普货', code: 'none', verdict: 'pass'}))},
        };
  const gate = await sellerSenseGate(rows, {run, review: false, size: 3});
  assert.deepEqual([gate.stats.failed, gate.stats.untagged, gate.stats.judged, gate.stats.available], [1, 3, 3, true]);
  assert.ok(gate.byId.has('R4') && gate.byId.has('R6'), '第二块照常判了');
  const down = await sellerSenseGate(rows, {
    run: async () => ({ok: false, available: false, errors: ['本机本地模型不可用']}),
    ledger: null,
    size: 3,
  });
  assert.deepEqual(
    [down.byId.size, down.stats.available, down.stats.untagged, down.stats.calls],
    [0, false, 6, 1],
    '模型没开：问一次就停，全部记为没判',
  );
  assert.equal(sellerSenseSummary(down.stats), null);
  assert.match(sellerSenseSummary(gate.stats), /看了 3 个：普货 3、不做 0、待核 0/);
});

test('闸：开了复审就用复审的结论，改判与否由程序比', async () => {
  const rows = [
    {id: 'A', title: 'Cruise Ship Magnetic Door Organizer'},
    {id: 'B', title: '9mm Pistol Cleaning Kit'},
  ];
  const run = async (name, input, opts) => ({
    ok: true,
    ms: 1,
    value: {
      items: input.items.map((it) => {
        const gun = it.title.includes('Cleaning');
        // 初判：两条都判待核（清洗包是涉枪周边、门挂收纳袋是"含磁铁"）；复审：把门挂改回普货
        if (gun) return {id: it.id, reason: '枪械清洁', code: 'gun-gear', verdict: 'check'};
        return opts?.label
          ? {id: it.id, reason: '磁吸门挂是普货', code: 'none', verdict: 'pass'}
          : {id: it.id, reason: '含磁铁', code: 'freight-sensitive', verdict: 'check'};
      }),
    },
  });
  const gate = await sellerSenseGate(rows, {run, review: true});
  assert.equal(gate.byId.get('A').changed, true, '复审把门挂收纳袋从待核改回普货');
  assert.equal(gate.byId.get('A').first.verdict, 'check');
  assert.equal(gate.byId.get('B').changed, false);
  assert.equal(gate.stats.changed, 1);
  const down = await sellerSenseGate(rows, {
    run: async () => ({ok: false, available: false, errors: ['本机本地模型不可用']}),
    ledger: null,
  });
  assert.equal(down.byId.size, 0);
  assert.equal(down.stats.available, false);
  assert.equal(sellerSenseSummary(down.stats), null);
  assert.match(sellerSenseSummary(gate.stats), /看了 2 个：普货 1、不做 0、待核 1，复审改判 1 个/);
});

test('把结论贴到判品结果上：硬码的 veto 默认不做；其余降待核且原因详情救不了；有点名行业的资质时只提醒', () => {
  const sense = new Map([
    ['a', {code: 'weapon', verdict: 'veto', reason: '枪弹匣'}],
    ['b', {code: 'gun-gear', verdict: 'check', reason: '枪套'}],
    ['c', {code: 'brand-ip', verdict: 'veto', reason: '大牌'}],
    ['d', {code: 'none', verdict: 'pass', reason: '普货'}],
  ]);
  const row = (id) => ({row: {id}, verdict: '可做', pending: [], notes: [], hard: []});
  const a = applySellerSense(row('a'), sense);
  assert.equal(a.verdict, '不做');
  assert.match(a.hard[0], /中国卖家常识闸（枪械弹药）：枪弹匣/);
  const b = applySellerSense(row('b'), sense);
  assert.equal(b.verdict, '待核');
  assert.match(b.pending[0], /中国卖家常识闸（涉枪周边）：枪套/);
  assert.equal(applySellerSense(row('c'), sense).verdict, '待核', '品牌不是硬码，降待核');
  assert.equal(applySellerSense(row('d'), sense).verdict, '可做');
  assert.equal(applySellerSense({...row('b'), verdict: '不做'}, sense).verdict, '不做', '关键词已经拦下的保持不做');
  assert.equal(applySellerSense(row('b'), sense, {regulated: 'pending'}).verdict, '待核');
  assert.equal(
    applySellerSense(row('a'), sense, {regulated: 'pending'}).verdict,
    '不做',
    '硬码在点名行业的画像下照样不做',
  );
  const noted = applySellerSense(row('b'), sense, {regulated: 'note'});
  assert.equal(noted.verdict, '可做');
  assert.match(noted.notes[0], /中国卖家常识闸/);
  assert.equal(applySellerSense(row('a'), sense, {regulated: 'note'}).verdict, '待核', '硬码在有资质的画像下降待核');
});

test('走一遍真的 askLocal（假本地模型服务）：提示词里带中文理由的要求，输出进了本地缓存与台账', async () => {
  const dir = tempDir('seller-sense-ask-');
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push(String(url));
    if (String(url).endsWith('/v1/models')) return json({object: 'list', data: [{id: LOCAL_MODEL}]});
    if (String(url).endsWith('/v1/chat/completions')) {
      const body = JSON.parse(init.body);
      assert.match(body.messages[0].content, /Chinese cross-border e-commerce seller/);
      const items = JSON.parse(body.messages[1].content.split('\n')[0]).items;
      return json({
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: JSON.stringify({
                items: items.map((it) => ({id: it.id, reason: '枪套，涉枪周边', code: 'gun-gear', verdict: 'check'})),
              }),
            },
            finish_reason: 'stop',
          },
        ],
        usage: {prompt_tokens: 300, completion_tokens: 20, total_tokens: 320},
      });
    }
    throw new Error(`测试没有准备这个地址：${url}`);
  };
  const {askLocal} = await import('../platforms/core/local.mjs');
  const gate = await sellerSenseGate([{id: 'A', title: 'Shoulder Holster'}], {
    review: false,
    ledger: null,
    run: (name, input, opts) =>
      askLocal(sellerSense, input, {
        ...opts,
        fetchImpl,
        ledger: join(dir, 'ledger.jsonl'),
        cacheDir: join(dir, 'cache'),
      }),
  });
  assert.equal(gate.byId.get('A').code, 'gun-gear');
  assert.equal(calls.length, 2, '探一次 + 推理一次');
  assert.ok(existsSync(join(dir, 'ledger.jsonl')));
});

test('闸：整块触发重复守卫（HTTP 500 token repeat limit）时拆成两半再问，不把整块丢掉', async () => {
  const rows = Array.from({length: 4}, (_, i) => ({id: `R${i + 1}`, title: `Item ${i + 1}`}));
  const seen = [];
  const run = async (name, input) => {
    seen.push(input.items.length);
    if (input.items.length > 2)
      return {
        ok: false,
        ms: 1,
        errors: ['本地模型调用失败：HTTP 500: {"error":"prediction aborted, token repeat limit reached"}'],
      };
    return {
      ok: true,
      ms: 1,
      value: {items: input.items.map((it) => ({id: it.id, reason: '普货', code: 'none', verdict: 'pass'}))},
    };
  };
  const gate = await sellerSenseGate(rows, {run, review: false, ledger: null});
  assert.deepEqual(seen, [4, 2, 2]);
  assert.equal(gate.stats.splitRetries, 1);
  assert.equal(gate.stats.failed, 0);
  assert.equal(gate.stats.untagged, 0);
  assert.equal(gate.stats.judged, 4);
});

test('闸：漏答的行整批补问最多两轮，仍没有结论的逐条单独问；全试完仍没有才记没判', async () => {
  const rows = [
    {id: 'A', title: 'Herb Grinder'},
    {id: 'B', title: 'Plain Box'},
    {id: 'C', title: 'Crate'},
  ];
  const seen = [];
  const answer = (items) =>
    items.map((it) => ({
      id: it.id,
      reason: it.title === 'Herb Grinder' ? '大麻配件' : '普货',
      code: it.title === 'Herb Grinder' ? 'tobacco-vape' : 'none',
      verdict: it.title === 'Herb Grinder' ? 'veto' : 'pass',
    }));
  const run = async (name, input) => {
    seen.push(input.items.map((it) => it.title).join('+'));
    const titles = input.items.map((it) => it.title);
    // 第一次只答 Plain Box；第二批补问只答 Crate；第三批单独问才答对 Herb Grinder
    if (titles.length === 3)
      return {ok: true, ms: 1, value: {items: answer(input.items.filter((it) => it.title === 'Plain Box'))}};
    if (titles.length === 2)
      return {ok: true, ms: 1, value: {items: answer(input.items.filter((it) => it.title === 'Crate'))}};
    return {ok: true, ms: 1, value: {items: answer(input.items)}};
  };
  const gate = await sellerSenseGate(rows, {run, review: false, ledger: null});
  assert.deepEqual(seen, ['Herb Grinder+Plain Box+Crate', 'Herb Grinder+Crate', 'Herb Grinder']);
  assert.equal(gate.stats.untagged, 0);
  assert.equal(gate.byId.get('A').code, 'tobacco-vape');
  assert.equal(gate.byId.get('B').verdict, 'pass');
  assert.equal(gate.byId.get('C').verdict, 'pass');
});

test('闸：复审分半重问时半边失败的行退回初判，不因为复审没跑成把初判也丢掉', async () => {
  const rows = [
    {id: 'A', title: 'Plain A'},
    {id: 'B', title: 'Plain B'},
    {id: 'C', title: 'Plain C'},
    {id: 'D', title: 'Plain D'},
  ];
  const run = async (name, input, opts) => {
    const titles = input.items.map((it) => it.title);
    if (opts?.label === 'seller-sense:review') {
      // 复审整块 4 条触发重复守卫；拆半后只让后半（C/D）跑成，前半（A/B）仍失败
      if (titles.length > 2)
        return {
          ok: false,
          ms: 1,
          errors: ['本地模型调用失败：HTTP 500: {"error":"prediction aborted, token repeat limit reached"}'],
        };
      if (titles.some((t) => t.includes('A') || t.includes('B')))
        return {
          ok: false,
          ms: 1,
          errors: ['本地模型调用失败：HTTP 500: {"error":"prediction aborted, token repeat limit reached"}'],
        };
      return {
        ok: true,
        ms: 1,
        value: {
          items: input.items.map((it) => ({
            id: it.id,
            reason: '复审改待核',
            code: 'other',
            verdict: 'check',
            changed: true,
          })),
        },
      };
    }
    return {
      ok: true,
      ms: 1,
      value: {items: input.items.map((it) => ({id: it.id, reason: '普货', code: 'none', verdict: 'pass'}))},
    };
  };
  const logs = [];
  const gate = await sellerSenseGate(rows, {run, review: true, ledger: null, log: (m) => logs.push(m)});
  assert.equal(gate.stats.judged, 4);
  assert.equal(gate.stats.untagged, 0);
  assert.equal(gate.byId.get('A').verdict, 'pass', 'A 的复审没跑成才退回初判');
  assert.equal(gate.byId.get('B').verdict, 'pass');
  assert.equal(gate.byId.get('C').verdict, 'check', 'C/D 复审成功按复审结论');
  assert.equal(gate.byId.get('D').verdict, 'check');
  assert.equal(gate.stats.reviewFailed, 1);
  assert.ok(logs.some((m) => m.includes('沿用初判')));
});
