// tests/duty-live.test.mjs — 关税税率联网核实（不花积分：fetch 全部注入，夹具是 2026-12-02 的官方回包）
//
// 2026-12-02 用户指出："关税本来就在持续变动，为啥不是选到品之后工作流自动联网去搜，非得写死在工作流里？"
// 钉住：① 算账前查官方税表（基础税率 + 301 归属），查到就用最新的并标日期；② 断网 / 离线 / 没pdftotext → 退回本地快照并说明；
// ③ 官方清单里没有的税号 = 确认没有 301，不是"没查到"；④ 缓存 7 天内不重复打接口。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fixture} from './_offline.mjs';

const tmp = offlineEnv();
const {
  parseHtsSearch,
  parseAdValoremPct,
  parseDutyRateText,
  parseChapter99Rate,
  parseChina301List,
  parseChina301Detail,
  parseHeadingTree,
  lookupHtsRate,
  lookupHtsHeading,
  lookupChina301,
  liveDutyFor,
  discoverHtsLive,
  resolveHtsForProduct,
  HTS_SEARCH_URL,
  HTS_EXPORT_URL,
  CHINA_TARIFFS_URL,
} = await import('../economics/duty-live.mjs');
const {dutyLayersUS} = await import('../economics/duty-us.mjs');

const SEARCH_9506 = fixture('hts.search.9506-91');
const SEARCH_9903 = fixture('hts.search.9903-88-15');
const SEARCH_7323_93 = fixture('hts.search.7323-93');
const EXPORT_7323 = fixture('hts.export.7323');
const EXPORT_8210 = fixture('hts.export.8210');
const EXPORT_6307 = fixture('hts.export.6307');
const LIST_TEXT = fixture('hts.china-tariffs.excerpt').text;
const NOW = new Date('2026-12-02T12:00:00Z');

/** 假的官方税表：只认夹具里有的税号与品目；记下每一次调用 */
function fakeWeb() {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith(HTS_SEARCH_URL)) {
      const code = decodeURIComponent(url.slice(HTS_SEARCH_URL.length));
      if (code === '9506.91.00') return {ok: true, json: async () => SEARCH_9506};
      if (code === '9903.88.15') return {ok: true, json: async () => SEARCH_9903};
      if (code === '7323.93.00') return {ok: true, json: async () => SEARCH_7323_93};
      if (code === '1234.56.78')
        return {ok: true, json: async () => [{htsno: '1234.56.78', general: 'Free', description: 'Imaginary item'}]};
      return {ok: true, json: async () => []};
    }
    if (url.startsWith(HTS_EXPORT_URL)) {
      const u = new URL(url);
      const from = u.searchParams.get('from');
      if (from === '7323') return {ok: true, json: async () => EXPORT_7323};
      if (from === '8210') return {ok: true, json: async () => EXPORT_8210};
      if (from === '6307') return {ok: true, json: async () => EXPORT_6307};
      return {ok: true, json: async () => []};
    }
    if (url === CHINA_TARIFFS_URL) return {ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer};
    throw new Error(`unexpected url ${url}`);
  };
  return {calls, fetchImpl, pdfToText: async () => ({ok: true, text: LIST_TEXT})};
}

test('解析官方税表回包：8 位行有税率，10 位统计位自己不带税率要退到父行', () => {
  const a = parseHtsSearch(SEARCH_9506, '9506.91.00');
  assert.equal(a.ok, true);
  assert.equal(a.ratePct, 4.6);
  assert.equal(a.htsno, '9506.91.00');
  assert.equal(a.statOnly, false);
  const b = parseHtsSearch(SEARCH_9506, '9506.91.00.30');
  assert.equal(b.ok, true);
  assert.equal(b.ratePct, 4.6);
  assert.equal(b.statOnly, true, '统计位：税率取自父行');
  const z = parseHtsSearch(
    [{htsno: '4419.11.00.00', general: '3.2%', description: 'Bread boards, chopping boards'}],
    '4419.11.00',
  );
  assert.equal(z.ok, true, '无统计细分的 8 位税号在官网写成 10 位 .00 行，要能命中');
  assert.equal(z.ratePct, 3.2);
  assert.equal(parseHtsSearch(SEARCH_9506, '9506.99.99').ok, false);
  assert.equal(parseHtsSearch([], '9506.91.00').ok, false);
  assert.equal(parseAdValoremPct('Free'), 0);
  assert.equal(parseAdValoremPct('17.6%'), 17.6);
  assert.equal(parseAdValoremPct('6.5¢/kg'), null, '复合税率不猜');
  assert.equal(parseAdValoremPct(''), null);
  assert.deepEqual(parseDutyRateText('3¢ each + 3%'), {ratePct: 3, specificUsdPerUnit: 0.03});
  assert.deepEqual(parseDutyRateText('1.7¢ each + 4.3%'), {ratePct: 4.3, specificUsdPerUnit: 0.017});
  assert.equal(parseDutyRateText('6.5¢/kg'), null, '按重量复合税仍不猜');
  const scissors = parseHtsSearch(
    [{htsno: '8213.00.90.00', general: '3¢ each + 3%', description: 'Other (including parts)'}],
    '8213.00.90',
  );
  assert.equal(scissors.ok, true);
  assert.equal(scissors.ratePct, 3);
  assert.equal(scissors.specificUsdPerUnit, 0.03);
});

test('解析《China Tariffs》与 99 章写法', () => {
  assert.equal(parseChina301List(LIST_TEXT, '9506.91.00'), '9903.88.15');
  assert.equal(parseChina301List(LIST_TEXT, '9506.91.00.30'), '9903.88.15', '统计位按 8 位父码查');
  assert.equal(parseChina301List(LIST_TEXT, '6307.90.9891'), null, '摘录里没有的就是没有');
  assert.equal(parseChapter99Rate(SEARCH_9903[0].general), 7.5);
  assert.equal(parseChapter99Rate('something else'), null);
});

test('联网核实：基础税率 + 301 归属都查到 → 用最新的并标日期；7 天内再查走缓存', async () => {
  const web = fakeWeb();
  const cacheDir = mkdtempSync(join(tmp, 'duty-'));
  delete process.env.SORFTIME_WEB_DISABLED;
  try {
    const live = await liveDutyFor({
      hts: '9506.91.00',
      origin: 'CN',
      cacheDir,
      now: NOW,
      fetchImpl: web.fetchImpl,
      pdfToText: web.pdfToText,
    });
    assert.equal(live.ok, true, JSON.stringify(live));
    assert.equal(live.base.ratePct, 4.6);
    assert.equal(live.section301.authority, '9903.88.15');
    assert.equal(live.section301.ratePct, 7.5);
    assert.equal(live.checkedAt, '2026-12-02');
    assert.deepEqual(live.sources, [`${HTS_SEARCH_URL}9506.91.00`, CHINA_TARIFFS_URL]);

    // 接到分层计算里：基础与 301 两层都标"联网核实 + 日期"，对华附加仍是快照
    const r = dutyLayersUS({hts: '9506.91.00', origin: 'CN', date: '2026-12-02', live});
    assert.equal(r.ok, true);
    assert.equal(r.totalPct, 24.6);
    assert.match(r.layers[0].label, /HTS 9506\.91\.00，2026-12-02 联网核实/);
    assert.equal(r.layers[0].live, true);
    assert.equal(r.layers[0].source, `${HTS_SEARCH_URL}9506.91.00`);
    assert.match(r.layers[1].label, /9903\.88\.15，2026-12-02 联网核实/);
    assert.equal(r.layers[2].live, undefined, '对华附加没有结构化来源，仍是快照');
    assert.equal(r.live.checkedAt, '2026-12-02');

    // 联网查到的税率如果和快照不一样，以联网为准
    const drifted = await liveDutyFor({
      hts: '9506.91.00',
      origin: 'CN',
      cacheDir: mkdtempSync(join(tmp, 'duty-')),
      now: NOW,
      fetchImpl: async (url) =>
        url.startsWith(HTS_SEARCH_URL)
          ? {ok: true, json: async () => [{htsno: '9506.91.00', general: '9%'}]}
          : {ok: false},
      pdfToText: async () => ({ok: false, reason: 'no pdftotext'}),
    });
    const r2 = dutyLayersUS({hts: '9506.91.00', origin: 'CN', date: '2026-12-02', live: drifted});
    assert.equal(r2.layers[0].ratePct, 9, '基础税率用联网值');
    assert.equal(r2.layers[1].ratePct, 7.5, '301 没查成，退回快照');
    assert.ok(r2.warnings.some(() => /301 归属没联网核实成/));

    // 第二次查：在 TTL 内，不再打接口
    const before = web.calls.length;
    const again = await liveDutyFor({
      hts: '9506.91.00',
      origin: 'CN',
      cacheDir,
      now: new Date('2026-12-03T00:00:00Z'),
      fetchImpl: web.fetchImpl,
      pdfToText: web.pdfToText,
    });
    assert.equal(again.ok, true);
    assert.equal(web.calls.length, before, '缓存命中就不联网');
    assert.equal(again.base.cached, true);
    // 过了 TTL 就重查
    const later = await liveDutyFor({
      hts: '9506.91.00',
      origin: 'CN',
      cacheDir,
      now: new Date('2026-12-20T00:00:00Z'),
      fetchImpl: web.fetchImpl,
      pdfToText: web.pdfToText,
    });
    assert.equal(later.ok, true);
    assert.ok(web.calls.length > before, '过了 7 天重新查');
  } finally {
    process.env.SORFTIME_WEB_DISABLED = '1';
  }
});

test('官方清单里没有的税号：确认"无 301 附加"，不是没查到；快照若记着，要提示快照过期', async () => {
  const web = fakeWeb();
  const cacheDir = mkdtempSync(join(tmp, 'duty-'));
  delete process.env.SORFTIME_WEB_DISABLED;
  try {
    const live = await liveDutyFor({
      hts: '1234.56.78',
      origin: 'CN',
      cacheDir,
      now: NOW,
      fetchImpl: web.fetchImpl,
      pdfToText: web.pdfToText,
    });
    assert.equal(live.ok, true);
    assert.equal(live.base.ratePct, 0);
    assert.equal(live.section301.authority, null);
    const r = dutyLayersUS({hts: '1234.56.78', origin: 'CN', date: '2026-12-02', live});
    assert.equal(r.ok, true);
    assert.equal(
      r.layers.some((l) => l.kind === '301'),
      false,
    );
    assert.ok(r.warnings.some(() => /没有 1234\.56\.78：按无 301 附加算/));
    // 快照里有、清单里没有 → 明说快照过期
    const stale = dutyLayersUS({
      hts: '6307.90.98',
      origin: 'CN',
      date: '2026-12-02',
      live: {...live, section301: {authority: null, ratePct: 0}},
    });
    assert.ok(stale.warnings.some(() => /快照过期/));
  } finally {
    process.env.SORFTIME_WEB_DISABLED = '1';
  }
});

test('断网 / 离线 / 没有 pdftotext：不崩，说明原因，分层计算退回本地快照', async () => {
  const cacheDir = mkdtempSync(join(tmp, 'duty-'));
  // 离线开关
  const off = await liveDutyFor({hts: '9506.91.00', origin: 'CN', cacheDir, now: NOW});
  assert.equal(off.ok, false);
  assert.match(off.note, /离线/);
  const rOff = dutyLayersUS({hts: '9506.91.00', origin: 'CN', date: '2026-12-02', live: off});
  assert.equal(rOff.totalPct, 24.6, '快照照常算');
  assert.ok(rOff.warnings.some(() => /没联网核实成/));
  delete process.env.SORFTIME_WEB_DISABLED;
  try {
    // 断网
    const down = await liveDutyFor({
      hts: '9506.91.00',
      origin: 'CN',
      cacheDir,
      now: NOW,
      fetchImpl: async () => {
        throw new Error('ECONNRESET');
      },
    });
    assert.equal(down.ok, false);
    assert.match(down.baseError, /官方税表没连上/);
    const rDown = dutyLayersUS({hts: '9506.91.00', origin: 'CN', date: '2026-12-02', live: down});
    assert.equal(rDown.totalPct, 24.6);
    // 没有 pdftotext：基础税率查到了，301 退回快照
    const web = fakeWeb();
    const noPdf = await liveDutyFor({
      hts: '9506.91.00',
      origin: 'CN',
      cacheDir: mkdtempSync(join(tmp, 'duty-')),
      now: NOW,
      fetchImpl: web.fetchImpl,
      pdfToText: async () => ({ok: false, reason: '本机没有 pdftotext'}),
    });
    assert.equal(noPdf.ok, false);
    assert.match(noPdf.section301Error, /pdftotext/);
    assert.equal(noPdf.base.ratePct, 4.6);
    const rNoPdf = dutyLayersUS({hts: '9506.91.00', origin: 'CN', date: '2026-12-02', live: noPdf});
    assert.equal(rNoPdf.totalPct, 24.6);
    assert.equal(rNoPdf.layers[0].live, true);
    assert.equal(rNoPdf.layers[1].live, undefined);
    // 单独用 lookup 也要稳
    assert.equal((await lookupHtsRate('bad', {cacheDir, now: NOW, fetchImpl: web.fetchImpl})).ok, false);
    assert.equal((await lookupChina301('9506.91.00', {cacheDir, now: NOW, fetchImpl: web.fetchImpl})).ok, false);
  } finally {
    process.env.SORFTIME_WEB_DISABLED = '1';
  }
});

// ---------------------------------------------------------------- 2026-12-02 补：PDF 换页符/10位 + 不认识的新品自动联网找税号

test('《China Tariffs》真实格式边界：换页符 \\f、10 位无点写法、8 位下多 99 章分裂', async () => {
  const sample = [
    '6307.90.9825   9903.88.15',
    '\f6307.90.9844   9903.91.07',
    '6307.90.9891   9903.88.15',
    '7013.49.2010   9903.88.15',
    '7013.49.2090   9903.88.15',
  ].join('\r\n');
  assert.equal(parseChina301List(sample, '6307.90.98.44'), '9903.91.07', '页首换页符 \\f 的行不漏');
  assert.equal(parseChina301List(sample, '6307.90.9891'), '9903.88.15', '10 位无点写法精确命中');
  assert.equal(parseChina301List(sample, '7013.49.20'), '9903.88.15', '8 位下全部 10 位子行同 99 章 → 直接命中');

  const split = parseChina301Detail(sample, '6307.90.98');
  assert.equal(split.split, true, '6307.90.98 下口罩 9903.91.07 与其他 9903.88.15 不同 → 报分裂');
  assert.deepEqual(split.authorities.sort(), ['9903.88.15', '9903.91.07']);

  // lookupChina301 遇到分裂不能报"无 301 附加"，必须 ok:false 让上层知道要定 10 位统计码
  const cacheDir = mkdtempSync(join(tmp, 'duty-split-'));
  const web = fakeWeb();
  delete process.env.SORFTIME_WEB_DISABLED;
  try {
    const r = await lookupChina301('6307.90.98', {
      cacheDir,
      now: NOW,
      fetchImpl: web.fetchImpl,
      pdfToText: async () => ({ok: true, text: sample}),
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /不同 10 位统计码/);
  } finally {
    process.env.SORFTIME_WEB_DISABLED = '1';
  }
});

test('parseHeadingTree 解析 USITC exportList 真实夹具：7323 / 8210（10位直带税率）/ 6307（catch-all Other）', () => {
  const t7323 = parseHeadingTree(EXPORT_7323, '7323');
  assert.equal(t7323.heading, '7323');
  assert.match(t7323.headingDesc, /Table, kitchen or other household articles/);
  assert.equal(
    t7323.entries.every((e) => e.hts.startsWith('7323.')),
    true,
    '末尾 7324 已被过滤',
  );
  const ss = t7323.entries.find((e) => e.hts === '7323.93.00');
  assert.ok(ss, '包含不锈钢 7323.93.00');
  assert.equal(ss.general, '2%');
  assert.match(ss.path, /Of stainless steel/);
  assert.match(ss.path, /Cooking and kitchen ware/);

  const t8210 = parseHeadingTree(EXPORT_8210, '8210');
  assert.equal(t8210.entries.length, 1, '8211 过滤掉，只剩 8210.00.00');
  assert.equal(t8210.entries[0].hts, '8210.00.00');
  assert.equal(t8210.entries[0].general, '3.7%');

  const t6307 = parseHeadingTree(EXPORT_6307, '6307');
  const catchAll = t6307.entries.find((e) => e.hts === '6307.90.98');
  assert.ok(catchAll);
  assert.match(catchAll.path, /and Other \(catch-all\)/, '不能让国旗/口罩把兜底 Other 盖掉');
});

test('新品自动联网找税号（discoverHtsLive）：本地表完全没有的新品 → 拉 USITC 官表 → 挑准 8 位并缓存 7 天', async () => {
  const web = fakeWeb();
  const cacheDir = mkdtempSync(join(tmp, 'duty-disc-'));
  let seenPickInput = null;
  const runLocal = async (name, input) => {
    if (name === 'hts-headings') return {ok: true, value: {headings: ['7323'], reason: '不锈钢宠物碗归 7323'}};
    if (name === 'hts-pick') {
      seenPickInput = input;
      const target = input.candidates.find((c) => c.hts === '7323.93.00');
      return {ok: true, value: {id: target.id, hts: target.hts, reason: '不锈钢材质的日用器皿'}};
    }
    throw new Error(`unexpected task ${name}`);
  };
  delete process.env.SORFTIME_WEB_DISABLED;
  try {
    const res = await discoverHtsLive({
      title: 'Stainless Steel Pet Dog Cat Feeding Bowl 32oz',
      category: 'Pet Supplies > Bowls',
      cacheDir,
      now: NOW,
      fetchImpl: web.fetchImpl,
      runLocal,
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.hts, '7323.93.00');
    assert.equal(res.general, '2%');
    assert.match(res.url, /exportList\?from=7323&to=7324/);
    assert.match(res.basis, /联网查美国海关税表找到候选 7323\.93\.00/);
    assert.match(res.basis, /以报关行为准/);
    // 铁律：不把税率传给模型，防止模型为了省税乱挑低税号
    assert.equal(
      seenPickInput.candidates.every((c) => !('general' in c)),
      true,
    );

    // 7 天内再次查 7323 品目走缓存，不重打 USITC 接口
    const before = web.calls.length;
    const hAgain = await lookupHtsHeading('7323', {
      cacheDir,
      now: new Date('2026-12-03T00:00:00Z'),
      fetchImpl: web.fetchImpl,
    });
    assert.equal(hAgain.ok, true);
    assert.equal(hAgain.cached, true);
    assert.equal(web.calls.length, before);

    // 边界：--no-local / 本地模型没开 / 模型选 null 都优雅降级
    const noLocal = await discoverHtsLive({
      title: 'Pet Bowl',
      cacheDir,
      now: NOW,
      useLocal: false,
      fetchImpl: web.fetchImpl,
      runLocal,
    });
    assert.equal(noLocal.ok, false);
    assert.match(noLocal.reason, /--no-local/);

    const localDown = await discoverHtsLive({
      title: 'Pet Bowl',
      cacheDir,
      now: NOW,
      fetchImpl: web.fetchImpl,
      runLocal: async () => ({ok: false, available: false}),
    });
    assert.equal(localDown.ok, false);
    assert.match(localDown.reason, /没开本地模型/);

    const noneFit = await discoverHtsLive({
      title: 'Mystery Item',
      cacheDir,
      now: NOW,
      fetchImpl: web.fetchImpl,
      runLocal: async (name) =>
        name === 'hts-headings'
          ? {ok: true, value: {headings: ['7323'], reason: '试一下'}}
          : {ok: true, value: {id: null, hts: null, reason: '都不贴合'}},
    });
    assert.equal(noneFit.ok, false);
    assert.match(noneFit.reason, /没有贴合子目/);
  } finally {
    process.env.SORFTIME_WEB_DISABLED = '1';
  }
});

test('resolveHtsForProduct 四级顺序：given > 联网官表（不再被本地 organizer 误劫持）> 本地快照兜底 > null', async () => {
  const web = fakeWeb();
  const cacheDir = mkdtempSync(join(tmp, 'duty-res-'));
  const runLocal = async (name, input) => {
    if (name === 'hts-headings') return {ok: true, value: {headings: ['7323'], reason: '不锈钢浴室置物架归 7323'}};
    const target = input.candidates.find((c) => c.hts === '7323.93.00');
    return {ok: true, value: {id: target.id, hts: target.hts, reason: '不锈钢材质家用置物架'}};
  };

  // 1. 显式给了 --hts 最优先
  const given = await resolveHtsForProduct({
    hts: '9506.91.00',
    title: 'Anything',
    cacheDir,
    fetchImpl: web.fetchImpl,
    runLocal,
  });
  assert.equal(given.hts, '9506.91.00');
  assert.equal(given.basis, 'given');
  assert.equal(web.calls.length, 0);

  // 2. 联网可用时优先查官网：不锈钢浴室架含 "Organizer"，不能被本地 6307 织物收纳篮正则劫持
  delete process.env.SORFTIME_WEB_DISABLED;
  try {
    const live = await resolveHtsForProduct({
      title: 'Adhesive Shower Caddy Rustproof Stainless Steel Bathroom Shelf Organizer 2-Pack',
      category: 'Bath > Shower Caddies',
      cacheDir,
      now: NOW,
      fetchImpl: web.fetchImpl,
      runLocal,
    });
    assert.equal(live.hts, '7323.93.00');
    assert.equal(live.basis, 'live-candidate');
    assert.match(live.note, /联网查美国海关税表/);
  } finally {
    process.env.SORFTIME_WEB_DISABLED = '1';
  }

  // 3. 离线时：已知品退回本地快照表，陌生新品返回 null 并写明原因
  const offlineKnown = await resolveHtsForProduct({title: 'Pull Up Assistance Resistance Bands 3-Pack', cacheDir});
  assert.equal(offlineKnown.hts, '9506.91.00');
  assert.equal(offlineKnown.basis, 'local-candidate');

  const offlineUnknown = await resolveHtsForProduct({title: 'Heavy Duty Garlic Press Stainless Steel', cacheDir});
  assert.equal(offlineUnknown.hts, null);
  assert.match(offlineUnknown.reason, /离线/);
});
