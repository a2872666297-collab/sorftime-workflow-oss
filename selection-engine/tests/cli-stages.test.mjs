// CLI 独有阶段的离线测试（不打真实请求）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  REALTIME_STATUS,
  classifyRealtimeStatus,
  parseSubmitResult,
  pickTaskForKeyword,
  parseSalesHistory,
  fetchRealtimeSerp,
  fetchAsinSalesHistory,
} from '../platforms/amazon/cli.mjs';

test('实时任务状态字典：只收录官方定义过的码', () => {
  assert.deepEqual(
    Object.keys(REALTIME_STATUS)
      .map(Number)
      .sort((a, b) => a - b),
    [0, 4, 11, 97, 98, 99],
  );
});

test('状态分类：完成才 ok，采集中不终态', () => {
  const done = classifyRealtimeStatus(0);
  assert.equal(done.ok, true);
  assert.equal(done.terminal, true);

  const running = classifyRealtimeStatus(99);
  assert.equal(running.terminal, false, '99 是采集中，不能当终态');
  assert.equal(running.ok, false);

  // 97 无匹配商品是**有效业务信号**，不是"程序失败"，但也不是 ok（拿不到数据）
  const noMatch = classifyRealtimeStatus(97);
  assert.equal(noMatch.terminal, true);
  assert.equal(noMatch.ok, false);
  assert.match(noMatch.desc, /业务信号/);

  // 4 积分不足 = 任务根本没执行
  assert.equal(classifyRealtimeStatus(4).ok, false);
  assert.match(classifyRealtimeStatus(4).desc, /没执行/);

  // 未知码不许当成功
  const unknown = classifyRealtimeStatus(12345);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.terminal, false);
});

test('提交结果解析：["关键词:任务号"] → 结构化', () => {
  assert.deepEqual(parseSubmitResult(['storage organizer:113988']), [{keyword: 'storage organizer', taskId: 113988}]);
  assert.deepEqual(parseSubmitResult(['a:1', 'b:2']), [
    {keyword: 'a', taskId: 1},
    {keyword: 'b', taskId: 2},
  ]);
  assert.deepEqual(parseSubmitResult([]), []);
  assert.deepEqual(parseSubmitResult(null), []);
  assert.deepEqual(parseSubmitResult(['没有冒号的任务']), [], '格式不认识就丢掉，不瞎猜');
});

test('按关键词找任务：取最新一条（避免拿到历史死任务）', () => {
  const rows = [
    {TaskId: 1, Keyword: 'storage organizer', CreateDate: '2026-11-20 10:00:00', Status: 98},
    {TaskId: 2, Keyword: 'storage organizer', CreateDate: '2026-11-24 18:17:27', Status: 99},
    {TaskId: 3, Keyword: 'other kw', CreateDate: '2026-11-24 19:00:00', Status: 0},
  ];
  assert.equal(pickTaskForKeyword(rows, 'storage organizer').TaskId, 2);
  assert.equal(pickTaskForKeyword(rows, 'STORAGE ORGANIZER').TaskId, 2, '关键词大小写不敏感');
  assert.equal(pickTaskForKeyword(rows, 'nope'), null);
  assert.equal(pickTaskForKeyword([], 'x'), null);
});

test('销量序列解析：列[2]是 sales type（1周销/2月销），不是多余字段', () => {
  const pts = parseSalesHistory([
    ['2026-11-23', '20000', '2'],
    ['2026-11-22', '19999', '1'],
    ['坏行'],
    null,
    ['2026-11-21', 'not-a-number', '2'],
    ['2026-11-20', '123'], // 只有两列，缺 sales type → 丢掉
  ]);
  assert.equal(pts.length, 3, '坏行/两列行被丢掉，保留 3 条合法行');
  // 解析器按日期升序排序（时间序列必须有序），所以 [0] 是最早的一条
  assert.equal(pts[0].date, '2026-11-21');
  assert.equal(pts[0].sales, null, '无法解析的数值给 null，不能当 0');
  assert.equal(pts[0].kind, 'monthly');
  assert.equal(pts[1].date, '2026-11-22');
  assert.equal(pts[1].salesType, 1);
  assert.equal(pts[1].kind, 'weekly', '列[2]=1 是周销');
  assert.equal(pts[2].date, '2026-11-23');
  assert.equal(pts[2].sales, 20000);
  assert.equal(pts[2].salesType, 2);
  assert.equal(pts[2].kind, 'monthly', '列[2]=2 是月销，不是日销');
});

test('销量序列解析：空数组/非数组不抛错', () => {
  assert.deepEqual(parseSalesHistory([]), []);
  assert.deepEqual(parseSalesHistory(null), []);
  assert.deepEqual(parseSalesHistory(undefined), []);
});

test('实时 SERP 端到端（注入调用）：先查状态，已完成就直接采，不重提；任务参数一次都没白烧', async () => {
  const calls = [];
  const call = (endpoint, params) => {
    calls.push([endpoint, params]);
    if (endpoint === 'KeywordSearchRealtimeRequestStatusQuery')
      return {Data: [{TaskId: 7, Keyword: 'yoga mat', CreateDate: '2026-11-27 10:00:00', Status: 0}]};
    if (endpoint === 'KeywordSearchRealtimeRequestCollection') return {Data: [{asin: 'B1', position: 3}]};
    throw new Error('不该走到这里：' + endpoint);
  };
  const r = await fetchRealtimeSerp({keyword: 'yoga mat', call, sleep: async () => {}});
  assert.equal(r.ok, true);
  assert.equal(r.taskId, 7);
  assert.equal(r.submitted, false, '已有完成任务时不许重提（重提拿回同一个死任务）');
  assert.deepEqual(r.items, [{asin: 'B1', position: 3}]);
  assert.ok(!calls.some(([e]) => e === 'KeywordSearchRealtimeRequest'), '没提交');
});

test('实时 SERP 端到端（注入调用）：没有任务才提交；轮询到 99 仍不完成就如实说还在跑', async () => {
  let statusCalls = 0;
  const calls = [];
  const call = (endpoint, params) => {
    calls.push([endpoint, params]);
    if (endpoint === 'KeywordSearchRealtimeRequestStatusQuery') {
      statusCalls += 1;
      return statusCalls === 1
        ? {Data: []}
        : {Data: [{TaskId: 9, Keyword: 'yoga mat', CreateDate: '2026-11-27 10:00:00', Status: 99}]};
    }
    if (endpoint === 'KeywordSearchRealtimeRequest') return {Data: ['yoga mat:9']};
    throw new Error('不该走到这里：' + endpoint);
  };
  const r = await fetchRealtimeSerp({keyword: 'yoga mat', call, maxPolls: 2, sleep: async () => {}});
  assert.equal(r.ok, false);
  assert.equal(r.submitted, true);
  assert.equal(r.status, 99);
  assert.match(r.reason, /轮询 2 次仍未完成/);
  assert.equal(calls.filter(([e]) => e === 'KeywordSearchRealtimeRequest').length, 1);
  assert.equal(calls.filter(([e]) => e === 'KeywordSearchRealtimeRequestCollection').length, 0, '没完成不许采集');
});

test('官方披露销量序列（注入调用）：周销/月销分开，最新值取各自最后一条', () => {
  const call = (endpoint, params) => {
    assert.equal(endpoint, 'AsinSalesVolume');
    assert.equal(params.asin, 'B0TEST');
    return {
      Data: [
        ['2026-11-21', '100', '2'],
        ['2026-11-22', '30', '1'],
        ['2026-11-23', '120', '2'],
        ['2026-11-24', '35', '1'],
      ],
    };
  };
  const r = fetchAsinSalesHistory({asin: 'B0TEST', call});
  assert.equal(r.latestMonthly, 120);
  assert.equal(r.latestMonthlyDate, '2026-11-23');
  assert.equal(r.latestWeekly, 35);
  assert.equal(r.weekly.length, 2);
  assert.equal(r.monthly.length, 2);
  assert.match(r.caveat, /不同口径/);
});
