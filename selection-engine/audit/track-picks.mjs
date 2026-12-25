// audit/track-picks.mjs — 选品记分牌：登记观察名单、定期复查、出记分牌。
// 用法（仓库根）：
//   node selection-engine/audit/track-picks.mjs --baseline[=<清单.json>…]   把清单登记进观察名单（0 积分）；不给路径就登记 out/boards/*/hidden-profit-picks.json
//   node selection-engine/audit/track-picks.mjs --check [--limit=N] [--groups=线索,不碰] [--before=<日期>]   重查一遍（每个品 1 次详情调用 = 1 积分），出记分牌
//   node selection-engine/audit/track-picks.mjs --report                    只用已有的快照重出记分牌（0 积分）
// 多久查一次：隔两三周才有意义（基线不满 7 天的不比）。同一个 ASIN 只认最早的那次基线，所以越早登记越好。
// 它回答的是"当初过的线和被摘出去的，后来走得有没有差别"——初筛那些线有没有用，只有这张表能说。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BudgetExceeded, startRun} from '../platforms/core/budget.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {shanghaiDay} from '../programs/shared.mjs';
import {
  GROUPS,
  checkable,
  mergeWatchlist,
  readJson,
  readJsonl,
  renderScoreboard,
  scoreboard,
  watchItemsFromPicks,
  watchItemsOf,
  watchlistEnvelope,
} from './pick-scoreboard.mjs';
import {runMainOrExit} from '../platforms/core/entry-runner.mjs';

const USAGE =
  '用法：node selection-engine/audit/track-picks.mjs --baseline[=<清单.json>…] ｜ --check [--limit=N] [--groups=线索,不碰] [--before=<日期>] ｜ --report';
// 仓库根：这个文件在 selection-engine/audit/ 下，往上两层
const here = fileURLToPath(new URL('../../', import.meta.url));
const WATCH = path.join(here, 'out', 'audit', 'picks-watchlist.json');
const SNAPS = path.join(here, 'out', 'audit', 'picks-watch-snapshots.jsonl');

export async function main(
  argv = process.argv.slice(2),
  {
    watchFile = WATCH,
    snapFile = SNAPS,
    cacheRoot = path.join(here, 'out', 'cache'),
    boardsDir = path.join(here, 'out', 'boards'),
    adapter: adapterGiven = null,
    now = new Date(),
    log = console.log,
  } = {},
) {
  const flag = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const has = (name) => argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  const mode = has('baseline') ? 'baseline' : has('check') ? 'check' : has('report') ? 'report' : null;
  if (!mode) {
    log(USAGE);
    return {ok: false, mode: null};
  }
  const day = shanghaiDay(now);
  const existing = watchItemsOf(readJson(watchFile)) ?? [];
  let calls = 0;
  let failed = 0;
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, text);
  };

  if (mode === 'baseline') {
    const arg = argv.find((a) => a.startsWith('--baseline='));
    const files = arg
      ? arg
          .slice('--baseline='.length)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : fs
          .readdirSync(path.join(here, 'out', 'boards'))
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
          .sort()
          .map((d) => path.join(here, 'out', 'boards', d, 'hidden-profit-picks.json'))
          .filter((f) => fs.existsSync(f));
    const items = [];
    for (const f of files) {
      const picks = readJson(path.resolve(repoRoot, f));
      if (!picks) {
        log(`跳过 ${f}：读不到`);
        continue;
      }
      // 清单里没记平台的（早先的清单）：并进去的那几轮 select.json 里有，按编号补上
      const platforms = new Map();
      for (const run of picks.runs ?? []) {
        const rep = readJson(
          path.join(path.dirname(path.resolve(repoRoot, f)), String(run?.name ?? ''), 'select.json'),
        );
        for (const p of rep?.picklist ?? [])
          if (p?.id && !platforms.has(String(p.id))) platforms.set(String(p.id), rep?.meta?.platform ?? null);
      }
      const one = watchItemsFromPicks(picks, {platforms});
      items.push(...one);
      log(
        `${f}：${one.length} 个品（${GROUPS.map((g) => `${g} ${one.filter((x) => x.group === g).length}`).join('、')}）`,
      );
    }
    const merged = mergeWatchlist(existing, items);
    write(watchFile, watchlistEnvelope(merged));
    log(
      `观察名单 ${merged.length} 个品（原来 ${existing.length} 个，新登记 ${merged.length - existing.length} 个）：${watchFile}`,
    );
    return {ok: true, mode, added: merged.length - existing.length, total: merged.length};
  }

  if (mode === 'check') {
    const groups = flag('groups')
      ? flag('groups')
          .split(',')
          .map((s) => s.trim())
      : [...GROUPS];
    const limit = flag('limit') ? Number(flag('limit')) : null;
    // --before=<日期>：只查这天和这天以前登记的（基线够久的才值得重查）。只查能复查的（见 checkable）：别的平台的编号拿去查亚马逊详情是白花调用
    const before = flag('before') ?? null;
    const wanted = existing.filter(
      (x) => groups.includes(x.group) && (!before || String(x.baselineDay ?? '') <= before),
    );
    const other = wanted.filter((x) => !checkable(x)).length;
    if (other) log(`跳过 ${other} 个：不是亚马逊的品，或编号不像 ASIN（复查现在只查亚马逊）`);
    const todo = wanted.filter(checkable).slice(0, Number.isFinite(limit) && limit > 0 ? limit : undefined);
    if (!todo.length) {
      log('观察名单里没有要查的品：先跑 --baseline 登记');
      return {ok: false, mode};
    }
    let adapter = adapterGiven;
    if (!adapter) {
      const {createSelectAdapter} = await import('../programs/select/adapters/index.mjs');
      adapter = await createSelectAdapter('amazon', {site: 'US', cacheRoot, day});
    }
    startRun({label: 'audit:track-picks', maxCalls: todo.length + 2, platform: 'amazon'});
    fs.mkdirSync(path.dirname(snapFile), {recursive: true});
    for (const it of todo) {
      const snap = {at: day, asin: it.asin};
      try {
        const p = await adapter.getProduct(it.asin);
        calls += 1;
        // 接口答了但售价、月销、评论没一个大于 0 的，等于没给数：链接多半下架了（编号查不到东西时也会这样回）
        if (p?.id && [p.price, p.salesMonthly, p.reviewCount].some((v) => typeof v === 'number' && v > 0)) {
          Object.assign(snap, {
            ok: true,
            price: p.price ?? null,
            sales: p.salesMonthly ?? null,
            reviews: p.reviewCount ?? null,
            seller: p.buyboxSeller ?? null,
          });
        } else {
          // 接口答了但没给数：链接多半下架了
          Object.assign(snap, {ok: false, missing: true});
        }
      } catch (err) {
        calls += 1;
        failed += 1;
        Object.assign(snap, {
          ok: false,
          error: err instanceof BudgetExceeded ? '调用上限' : String(err?.message ?? err).slice(0, 80),
        });
        fs.appendFileSync(snapFile, `${JSON.stringify(snap)}\n`);
        if (err instanceof BudgetExceeded) break;
        continue;
      }
      fs.appendFileSync(snapFile, `${JSON.stringify(snap)}\n`);
    }
    log(`复查 ${calls} 个品（调用失败 ${failed} 个）：${snapFile}`);
  }

  // check 和 report 都走到这：用观察名单 + 全部快照出记分牌
  const snaps = readJsonl(snapFile);
  const sb = scoreboard(existing, snaps);
  const report = path.join(boardsDir, day, 'picks-scoreboard.md');
  const latestAt = snaps.length ? snaps[snaps.length - 1].at : null;
  // 表头的"几次详情调用"：刚查的就是这次的次数；只重出记分牌时数最近那一轮的快照条数
  write(
    report,
    renderScoreboard(sb.byGroup, sb.rows, {
      day,
      checkedAt: latestAt,
      calls:
        mode === 'check'
          ? calls
          : latestAt
            ? snaps.filter((s) => s.at === latestAt && sb.rows.some((r) => r.base.asin === String(s.asin))).length
            : null,
      skipped: sb.skipped,
    }),
  );
  for (const g of GROUPS) {
    const s = sb.byGroup[g];
    if (s.registered)
      log(`${g}：登记 ${s.registered}，满比较期 ${s.compared}，链接没了 ${s.gone}，月销多了 ${s.up}、少了 ${s.down}`);
  }
  log(`${report}`);
  return {ok: true, mode, report, byGroup: sb.byGroup};
}

runMainOrExit(import.meta.url, main);
