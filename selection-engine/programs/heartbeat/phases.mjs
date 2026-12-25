// programs/heartbeat/phases.mjs — 心跳的采集/选品/清单/复查阶段（依赖入口注入的 step，顺序与行为不变）
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join, resolve as resolvePath} from 'node:path';
import {repoRoot} from '../../platforms/core/mcp.mjs';
import {addDays, MIN_DAYS} from '../../audit/pick-scoreboard.mjs';
import {backfillFlow, collectFlow} from '../brief/flow.mjs';
import {platformLabel} from '../brief/platforms.mjs';
import {DAILY_TARGETS} from './constants.mjs';
import {cnDay, list} from './status.mjs';

export async function runCollectAndSelectPhases(ctx, {platforms, maxCalls, backfillMax, over}) {
  const {args, day, log, dry, step, series} = ctx;
  if (args.collect && !over) {
    for (const p of platforms) {
      await step(`采集 ${platformLabel(p)}`, {
        credit: true,
        run: async () => {
          const out = await collectFlow(
            {
              ...DAILY_TARGETS[p],
              platform: p,
              max: maxCalls,
              ...(series ? {series} : {}),
              ...(args.out ? {out: args.out} : {}),
            },
            {day, log: (m) => console.log(`  ${m}`)},
          );
          // 2026-12-18 审计修 F-015：采集警告（接口报错/积分不足/没数据）和调用上限用完以前都被记成 ✅
          if (!out) throw new Error('采集没有完成（调用上限用完或提前中止，已采到的已落盘）');
          if (out.warnings?.length) {
            const head = out.warnings.slice(0, 3).join('；');
            throw new Error(
              `采集没有全部成功（${out.warnings.length} 个问题）：${head}${out.warnings.length > 3 ? '…' : ''}`,
            );
          }
          return out;
        },
      });
    }
  }
  if (args.backfill && !over) {
    await step('回填 TikTok 商品走势', {
      credit: true,
      run: async () => {
        const out = await backfillFlow(
          {...(series ? {series} : {}), ...(backfillMax === null ? {} : {max: backfillMax})},
          {day, log: (m) => console.log(`  ${m}`)},
        );
        // 2026-12-18 复核补：回填遇到额度耗尽/商品失败不能记 ✅
        if (!out) throw new Error('回填没有完成（调用上限用完或提前中止）');
        if (out.failed?.length) throw new Error(`回填有 ${out.failed.length} 个商品失败（下次重试）`);
        return out;
      },
    });
  }
  if (args.select) {
    const picks = list(args.select);
    const {dailyPlan} = await import('../daily.mjs');
    const plans = picks.map((p) => dailyPlan({platform: p}));
    for (const plan of plans) {
      await step(`日常选品 ${plan.platform}`, {
        credit: true,
        run: async () => {
          const {main: dailyMain} = await import('../daily.mjs');
          return dailyMain([
            `--platform=${plan.platform}`,
            ...(args.max === undefined ? [] : [`--max=${maxCalls}`]),
            ...(args.yes ? ['--yes'] : []),
          ]);
        },
      });
    }
    if (dry && plans.length)
      log(`--dry：选品没跑。${plans.map((p) => `${p.platform} 预估约 ${p.estimate} 积分`).join('；')}`);
  }
}

export async function runLeadsPhase(ctx) {
  const {args, day, dry, step, steps, leads, boardsDir, now, watchPaths} = ctx;
  let leadsOut = null;
  // ⑤.2 出清单（0 积分，2026-12-09）：今天有选品的输出就并清单 → 登记记分牌 → 图落盘，不用人再跑一条命令。
  // 输入没变不重并（leads-pipeline 自己判）；看图盖章留给人（它给照抄的命令）；深挖花积分，不在这里跑。
  // --dry 不做（它会写清单和登记）；今天没有选品的输出就跳过，不算失败；--no-leads 关
  if (!dry && args['no-leads'] !== true) {
    const boardsRoot = leads?.boardsRoot ?? boardsDir ?? resolvePath(repoRoot, 'out', 'boards');
    const dayDir = join(boardsRoot, day);
    let realRuns = 0;
    try {
      for (const e of readdirSync(dayDir, {withFileTypes: true})) {
        if (!e.isDirectory()) continue;
        const f = join(dayDir, e.name, 'select.json');
        if (!existsSync(f)) continue;
        let selfcheck = false;
        try {
          selfcheck = JSON.parse(readFileSync(f, 'utf8'))?.meta?.selfcheck === true;
        } catch {
          // 读不懂的交给 leads-pipeline 去报
        }
        if (!selfcheck) realRuns += 1;
      }
    } catch {
      // 这天的目录还没有
    }
    if (!realRuns) {
      steps.push({name: '出清单', status: 'skip', note: '今天还没有选品的输出'});
    } else {
      leadsOut = await step('出清单', {
        run: async () => {
          const {main: leadsMain} = await import('../../audit/leads-pipeline.mjs');
          const r = await leadsMain([`--day=${day}`], {
            boardsRoot,
            watchFile: watchPaths.watchFile,
            snapFile: watchPaths.snapFile,
            ...(leads?.download ? {download: leads.download} : {}),
            ...(leads?.judgeRun ? {judgeRun: leads.judgeRun} : {}),
            ...(now ? {now} : {}),
            log: (m) => console.log(`  ${m}`),
          });
          if (!r?.ok) throw new Error('清单没出成（看上面的输出）');
          return r;
        },
      });
    }
  }
  return leadsOut;
}

export async function runRecheckPhase(ctx, {scoreboard, over}) {
  const {args, day, log, step, watchPaths, cacheRoot, boardsDir, now} = ctx;
  // ⑤.5 复查记分牌（花积分，--recheck 才跑；2026-12-08）：内部走 track-picks --check 的逻辑，
  // 不满 7 天的不查（--before 卡住）、同一天查过就不重复；预估已经在上面并入合计，超请示线没授权就跟着整段不跑
  if (args.recheck && !over) {
    if (!scoreboard) {
      log('记分牌：名单没读成（看上面的 ✗），--recheck 没跑');
    } else if (!scoreboard.registered) {
      log(
        '记分牌：还没登记过观察名单，--recheck 没东西可查（先跑 node selection-engine/audit/track-picks.mjs --baseline 登记）',
      );
    } else if (scoreboard.checkedToday) {
      log('记分牌：今天已经复查过了，不重复（快照里有今天查成的记录）；要再查就明天，或手动跑 track-picks --check');
    } else if (!(scoreboard.readyCount > 0)) {
      log(
        `记分牌：还不到复查时候，--recheck 没跑（${scoreboard.earliestReadyDay ? `最早满 7 天是 ${cnDay(scoreboard.earliestReadyDay)}` : '名单里还没有满 7 天的品'}）`,
      );
    } else {
      const before = addDays(day, -MIN_DAYS);
      await step('记分牌复查', {
        credit: true,
        run: async () => {
          const {main: trackMain} = await import('../../audit/track-picks.mjs');
          const r = await trackMain(['--check', `--before=${before}`], {
            watchFile: watchPaths.watchFile,
            snapFile: watchPaths.snapFile,
            ...(cacheRoot ? {cacheRoot} : {}),
            ...(boardsDir ? {boardsDir} : {}),
            ...(now ? {now} : {}),
            log: (m) => console.log(`  ${m}`),
          });
          if (!r?.ok) throw new Error('复查没跑成（看上面的输出）');
          return r;
        },
      });
    }
  }
}
