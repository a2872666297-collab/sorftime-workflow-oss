// programs/heartbeat/status.mjs — 心跳的纯函数/本地只读提醒（从 heartbeat.mjs 拆出，行为不变）
import {existsSync, readFileSync} from 'node:fs';
import {CREDIT_APPROVAL_LIMIT, creditMeasuredForTool, estimateCredits} from '../../platforms/core/budget.mjs';
import {GROUPS, MIN_DAYS, addDays, readJsonl, watchItemsOf, watchlistStatus} from '../../audit/pick-scoreboard.mjs';
import {platformLabel} from '../brief/platforms.mjs';
import {snapshotDatesFor} from '../brief/store.mjs';
import {HEARTBEAT_PLATFORMS, STALE_AFTER_DAYS, DAY_MS, WATCH_FILE, SNAP_FILE} from './constants.mjs';

/**
 * 各平台最新一份快照是哪天的、隔了几天（纯函数，不发请求）。没采过的平台 last=null。
 * @returns {{platform:string, label:string, last:string|null, daysAgo:number|null, snapshots:number, stale:boolean}[]}
 */
export function snapshotFreshness({series = undefined, today, platforms = HEARTBEAT_PLATFORMS} = {}) {
  const now = new Date(`${today}T00:00:00Z`).getTime();
  return platforms.map((p) => {
    const dates = snapshotDatesFor(p, series ? {series} : {});
    const last = dates.at(-1) ?? null;
    const daysAgo = last ? Math.round((now - new Date(`${last}T00:00:00Z`).getTime()) / DAY_MS) : null;
    return {
      platform: p,
      label: platformLabel(p),
      last,
      daysAgo,
      snapshots: dates.length,
      stale: daysAgo === null || daysAgo >= STALE_AFTER_DAYS,
    };
  });
}

/** 采集的预估上限（积分）：每个平台"调用上限 × 跑前粗估单价"相加。只用于跑前拦截，不是账单 */
export function collectEstimate({platforms, maxCalls, backfillMax = null} = {}) {
  const collect = (platforms ?? []).reduce((sum, p) => sum + estimateCredits(maxCalls, {platform: p, floor: true}), 0);
  const backfill = backfillMax === null ? 0 : estimateCredits(backfillMax, {platform: 'tiktok', floor: true});
  return {collect, backfill, total: collect + backfill};
}

/** yyyy-mm-dd → "X 月 X 日"（给人看的日期，年份省掉——提醒看的是"哪天"，隔年再说） */
export const cnDay = (iso) => {
  const [, m, d] = String(iso ?? '').split('-');
  return m && d ? `${Number(m)} 月 ${Number(d)} 日` : String(iso ?? '判不了');
};

/**
 * 失败步骤摘要（2026-12-18 审计 F-012）：完整错误写入独立日志文件，汇总里只放"日志路径 + 错误头尾"，
 * 不再把整段 pre-commit 输出截成 200 字丢在汇总里；摘要长度有上限，完整内容一定在日志文件里。
 */
const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

export function summarizeStepError(fullText, {logPath = null, maxLen = 400} = {}) {
  const raw = String(fullText ?? '');
  const clean = raw.replace(ANSI_ESCAPE_RE, '').replace(/\s+/g, ' ').trim();
  const prefix = logPath ? `完整输出 ${raw.length} 字符已写入 ${logPath}` : `完整输出 ${raw.length} 字符`;
  const headLen = 90;
  const head = clean.slice(0, headLen) + (clean.length > headLen ? '…' : '');
  const room = maxLen - prefix.length - head.length - 10;
  let tail = '';
  if (clean.length > headLen && room > 20) {
    const cut = Math.min(room, 200);
    tail = clean.slice(-cut);
    if (clean.length > headLen + cut) tail = `…${tail}`;
  }
  let out = tail ? `${prefix}；头：${head}；尾：${tail}` : `${prefix}；${head}`;
  if (out.length > maxLen) out = out.slice(0, maxLen);
  return out;
}
/**
 * 读观察名单 + 算到没到复查时候（0 积分，只读本地文件，2026-12-08）。
 * 名单不存在 / 空文件 → registered:false（提醒"还没登记过"，不算失败）；
 * 旧版蓝海写的裸数组（2026-12-12~12-14 心跳失败根因）→ 按条目兼容读取，不丢数据；
 * 文件在但读不懂 / 结构不对 → 抛错并给出可用修复步骤（先备份再重登记），算这一步没成。
 */
export function readWatchStatus({watchFile = WATCH_FILE, snapFile = SNAP_FILE, today} = {}) {
  if (!existsSync(watchFile))
    return {registered: false, checkedToday: false, today, ...watchlistStatus([], [], {today})};
  let raw;
  try {
    raw = readFileSync(watchFile, 'utf8');
  } catch (e) {
    throw new Error(
      `观察名单读不出来（${watchFile}）：${String(e?.message ?? e)}；先备份该文件，再跑 node selection-engine/audit/track-picks.mjs --baseline 重登记一次`,
      {cause: e},
    );
  }
  if (!raw.trim())
    return {
      registered: false,
      checkedToday: false,
      today,
      note: '观察名单文件是空的（按还没登记处理）',
      ...watchlistStatus([], [], {today}),
    };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(
      `观察名单读不懂（${watchFile}）：不是合法 JSON（${String(e?.message ?? e)}）。先备份该文件，再跑 node selection-engine/audit/track-picks.mjs --baseline 重登记一次`,
      {cause: e},
    );
  }
  const items = watchItemsOf(parsed);
  if (items === null)
    throw new Error(
      `观察名单读不懂（${watchFile}）：结构不对（既不是 {items:[...]} 也不是早期裸数组）。先备份该文件，再跑 node selection-engine/audit/track-picks.mjs --baseline 重登记一次`,
    );
  const legacyFormat = Array.isArray(parsed);
  const snaps = readJsonl(snapFile);
  return {
    registered: items.length > 0,
    ...(legacyFormat ? {legacyFormat: true} : {}),
    // 同一天已经复查过就不重复：快照里有今天"查成了"的记录就算查过（全是调用失败的那轮不算，可以再试）
    checkedToday: snaps.some(
      (s) => String(s?.at ?? '').slice(0, 10) === today && (s.ok === true || s.missing === true),
    ),
    today,
    ...watchlistStatus(items, snaps, {today}),
  };
}

/**
 * 记分牌提醒的文案（2026-12-08）：同时进控制台和心跳日报摘要。
 * "该复查了"的判定和间隔都是自定线（间隔见 pick-scoreboard.mjs 的 RECHECK_INTERVAL_DAYS，取两周）；
 * 预估按"每条 1 次详情调用"，单价读仓库单价表（budget.mjs 的 CREDIT_PER_TOOL），不写死。
 * @param {object} st readWatchStatus 的返回
 * @returns {string[]} 一行一条
 */
export function scoreboardLines(st) {
  if (!st.registered)
    return [
      '记分牌：还没登记过观察名单（跑 node selection-engine/audit/track-picks.mjs --baseline 登记之后，这里才提醒什么时候复查）',
      ...(st.note ? [`记分牌：${st.note}`] : []),
    ];
  const groups = [
    ...GROUPS.map((g) => [g, st.byGroup[g] ?? 0]),
    ...Object.entries(st.byGroup).filter(([g]) => !GROUPS.includes(g)),
  ]
    .filter(([, n]) => n > 0)
    .map(([g, n]) => `${g} ${n}`)
    .join('、');
  const plats = Object.entries(st.byPlatform)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([p, n]) => `${platformLabel(p)} ${n}`)
    .join('、');
  const lines = [
    `记分牌：观察名单 ${st.total} 条（${groups}）${plats ? `；按平台：${plats}` : ''}；基线 ${st.earliestBase ?? '缺'} ～ ${st.latestBase ?? '缺'}`,
  ];
  if (st.legacyFormat) lines.push('记分牌：观察名单是旧版裸数组格式（已按条目兼容读取；下次写入按新信封格式）');
  const checked = st.lastCheckDay
    ? `最近一次复查 ${st.lastCheckDay}（${st.daysSinceCheck === 0 ? '今天' : `${st.daysSinceCheck} 天前`}）`
    : '还没复查过';
  lines.push(`记分牌：能复查的（亚马逊）${st.checkableCount} 条，满 7 天可复查 ${st.readyCount} 条；${checked}`);
  if (st.checkableCount === 0) {
    lines.push('记分牌：名单里没有能复查的品——复查现在只查亚马逊的品，别的平台的记着但查不了');
    return lines;
  }
  if (st.due) {
    const before = addDays(st.today, -MIN_DAYS);
    const unit = creditMeasuredForTool('product_detail', {platform: 'amazon'});
    let line = `⏰ 记分牌该复查了：node selection-engine/audit/track-picks.mjs --check --before=${before}，预估约 ${st.readyCount * unit} 积分（每条 1 次详情调用，单价按仓库单价表）`;
    // 跑前粗估口径（和 track-picks 里 startRun 同一算法）会超请示线的话，先说清怎么才能跑
    if (estimateCredits(st.readyCount + 2, {platform: 'amazon', floor: true}) > CREDIT_APPROVAL_LIMIT) {
      line += '；超过请示线会拦：要跑先由人手动加 --approve-credits，或给 --check 加 --limit 分批查';
    }
    lines.push(line);
  } else if (st.readyCount === 0) {
    lines.push(
      st.earliestReadyDay
        ? `记分牌：还不到复查时候：最早满 7 天是 ${cnDay(st.earliestReadyDay)}`
        : '记分牌：还不到复查时候：名单里还没有满 7 天的品',
    );
  } else {
    const when = st.daysSinceCheck === 0 ? '今天' : `${st.daysSinceCheck} 天前`;
    lines.push(
      `记分牌：还不到复查时候：${st.lastCheckDay} 刚复查过（${when}），${cnDay(st.nextCheckDay)} 再看（复查间隔 ${st.interval} 天是自定线，满 7 天的 ${st.readyCount} 条先记着）`,
    );
  }
  return lines;
}

export const list = (v) =>
  v === undefined || v === true || v === ''
    ? []
    : String(v)
        .split(/[,，]/)
        .map((x) => x.trim())
        .filter(Boolean);
