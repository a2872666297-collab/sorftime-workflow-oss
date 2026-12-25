// heartbeat.mjs — 心跳：一条命令跑完每天该做的事（给系统定时用）。
//
// 为什么要有它（2026-12-08）：以前"每天该做的事"散在几条命令里（知识库自检 / 各平台采快照 / 出日报 / 日常选品），
// 仓库里没有任何一处把它们串起来——机制做得再全，没人每天按时按一遍，等于没有（daily.mjs 文件头自己的话）。
//
// 三档，花钱的默认都不做：
//   默认（不花积分）  ① 知识库自检 ② 看各平台快照新不新 ③ 记分牌提醒（观察名单该不该复查，2026-12-08 加）
//                      ③.5 出清单（今天有选品的输出就并清单 → 登记记分牌 → 下图；2026-12-09 加） ④ 用现有快照出日报
//                      ⑤ 自动提交当日 series 快照 → ⑤.5 本地数据快照（out/backup/snapshots，保留最近 14 份；没变的文件硬链接复用）
//                      ⑥ 清 90 天前的旧 trace（台账/原始留痕不碰）
//   --collect          给各平台采当天快照（每个平台各设调用上限）；开了它，出日报就排到采集之后
//   --backfill         给 TikTok 新商品回填历史走势（月更的活，月初跑一次就够）
//   --select=a,b       按平台各跑一轮日常选品（走 daily.mjs，它自己有 300 积分的日常线）
//   --recheck          顺手复查记分牌（花积分；内部走 track-picks --check，基线不满 7 天的不查、同一天查过就不重复）
//
// 纪律：
//   · 这里不直接发请求：花钱的步骤一律调各程序自己的入口（它们内部只走 guardedCall、各自留痕记账）；
//   · 花积分的步骤跑前先报预估上限；合计超过请示线（3000 积分，2026-12-10 用户定调，原 1500 / 500）又没有明确授权，就整段不跑；
//   · 一步失败不拖垮后面的步骤，但退出码不为 0——定时任务靠它知道今天有没有出事（记分牌的提醒不算失败，
//     名单读不懂才算这一步没成）；
//   · 这里不建定时任务：什么时候跑由系统调度器决定，照抄的命令见 HELP。

import {CREDIT_APPROVAL_LIMIT} from '../platforms/core/budget.mjs';
import {runHeartbeat} from './heartbeat/run.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

export {LABEL, HEARTBEAT_PLATFORMS, STALE_AFTER_DAYS, DAILY_TARGETS} from './heartbeat/constants.mjs';
export {
  snapshotFreshness,
  collectEstimate,
  summarizeStepError,
  readWatchStatus,
  scoreboardLines,
} from './heartbeat/status.mjs';
export {writeSummary} from './heartbeat/summary.mjs';

const HELP = `心跳：一条命令跑完每天该做的事（给系统定时用）
  node selection-engine/programs/heartbeat.mjs                    默认只做不花钱的：知识库自检 + 看各平台快照新不新 + 记分牌提醒 + 出清单 + 出日报 + 自动提交当日 series 快照 + 本地数据快照 + 清旧 trace
  node selection-engine/programs/heartbeat.mjs --collect          另外给各平台采当天快照（花积分；每个平台各设调用上限）
  node selection-engine/programs/heartbeat.mjs --recheck          顺手复查记分牌（花积分；观察名单里基线满 7 天的品，每个 1 次详情调用；同一天查过就不重复、不满 7 天的不查）
  node selection-engine/programs/heartbeat.mjs --collect --backfill    再给 TikTok 新商品回填历史走势（花积分；月更的活，月初跑一次）
  node selection-engine/programs/heartbeat.mjs --select=amazon,tiktok  再按平台各跑一轮日常选品（花积分；走 daily.mjs，有 300 积分日常线）
参数：
  --platforms=amazon,tiktok,walmart,shopee,temu   --collect 采哪几个平台，默认五个全采
  --max=<n>            采集时每个平台的调用上限，默认 12（每个平台每天只盯一个类目，正常用不到 5 次）
  --backfill-max=<n>   回填的调用上限，默认沿用回填自己的（80）
  --dry                不发请求、不花积分：照常跑 0 积分步骤（知识库自检/快照/记分牌/出日报并写汇总），花积分、备份、提交、清单、清理 trace 步骤跳过
  --yes                日常选品预估超过日常线时明确认账（定时任务里别加）
  --no-leads           不自动出清单（默认：今天有选品的输出就并清单 → 登记记分牌 → 下图，0 积分；看图盖章和深挖留给人）
  --no-series-commit   不自动提交当日 series 快照（默认会提交；只提交 series/<平台>/data/{raw,snapshots}/<上海当日>/）
  --series=<目录>      快照仓库根目录（默认仓库里的 series/）    --out=<目录>  日报输出目录（默认 out/boards/<上海日期>）
  --approve-credits    花积分步骤合计预估超过请示线（${CREDIT_APPROVAL_LIMIT} 积分）时才需要；须你明确同意，由人手动加
退出码：0 = 都正常；1 = 有一步失败或被拒绝（定时任务靠它报警）
定时任务里照抄（仓库根目录；日志自己落到 out/heartbeat/）：
  Windows 任务计划程序（每天 09:00；heartbeat.cmd 是给任务计划程序用的启动器，跑完的输出追加在 out/heartbeat/task.log）：
    schtasks /Create /SC DAILY /ST 09:00 /TN SorftimeHeartbeat /TR <仓库根目录>\\selection-engine\\programs\\heartbeat.cmd /F
  cron（每天 09:00）：
    0 9 * * * cd <仓库根目录> && node selection-engine/programs/heartbeat.mjs --collect`;

/**
 * 心跳主体。参数从传入的 argv 解析（不发请求的步骤之外是否花钱，全看有没有开对应的开关）。
 * @param {string[]} argv
 * @param {{summaryDir?: string, watchFile?: string, snapFile?: string, cacheRoot?: string, boardsDir?: string, now?: Date, backup?: boolean | {root?: string, backupDir?: string, keep?: number}, alert?: boolean | Record<string, any>, retention?: boolean | {traceDir?: string, days?: number}, seriesCommit?: boolean | {root?: string}}} [opts]
 *   汇总写到哪（默认 out/heartbeat/）与观察名单 / 快照 / 复查落盘在哪（默认仓库 out/ 下，测试指到临时目录）；now 测试注入"今天"
 * @returns {Promise<object>} 汇总 {day, dry, steps, freshness, knowledge, scoreboard, estimate, refused, failed}
 */
export async function heartbeat(argv = process.argv.slice(2), opts = {}) {
  return runHeartbeat(argv, opts, {HELP});
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  heartbeat()
    .then((s) => {
      if (s?.failed) process.exitCode = 1;
    })
    .catch((err) => {
      console.error(err?.message ?? err);
      process.exit(1);
    });
}
