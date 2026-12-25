// programs/heartbeat/constants.mjs — 心跳常量与默认目标（从 heartbeat.mjs 拆出，值不变）
import {resolve as resolvePath} from 'node:path';
import {repoRoot} from '../../platforms/core/mcp.mjs';

export const LABEL = 'heartbeat';

/** 每天盯哪几个平台的快照（需求侧五个；1688 / 社媒不产需求侧数据） */
export const HEARTBEAT_PLATFORMS = Object.freeze(['amazon', 'tiktok', 'walmart', 'shopee', 'temu']);

/**
 * 采集时每个平台的调用上限。每个平台每天只盯一个类目（见 DAILY_TARGETS），正常用不到 5 次；
 * 定成 12 是留余量，同时把最坏情况的一天卡在百来积分以内（以前沿用日报的 40，五个平台最坏 400）。
 */
export const DEFAULT_COLLECT_MAX = 12;
/** 快照隔几天算"没在跳"：每天采一次，隔 2 天以上就是断了 */
export const STALE_AFTER_DAYS = 2;
export const DAY_MS = 86400000;

/**
 * 每天默认采什么。每一条都是仓库里实测过的（节点 + 站点 + 词），不是拍脑袋写的；五个平台盯的是同一个题材
 * （收纳整理，也就是跨平台对照表的默认题材），日报里的对照表才对得上号：
 *   amazon  类目 3744031 + 词 storage organizer：日报帮助里给的默认例子
 *   tiktok  852744（Storage Bags，2026-11-24 实测）+ 类目和商品都采。以前不给类目 = 采 Home Supplies 整棵树，
 *           一天几十次调用、对照表要的那个类目还不一定在里面；现在只盯对照表用的那一个
 *   walmart File Organizers（1229749_7431192_3406177）：类目报表真实调用用过的节点；商品只能按词搜
 *   shopee  11011300（Storage，Home Organisation 下的子类，2026-12-08 实测走势有数据）+ 类目和商品都采。
 *           以前盯的 11011338 其实是"水瓶保温杯"，进不了收纳整理的对照表；上一级 11011297 走势是空的
 *   temu    1723（Kitchen Storage & Organization）：类目检索真实回包里的节点
 */
export const DAILY_TARGETS = Object.freeze({
  amazon: Object.freeze({categories: ['3744031'], keywords: ['storage organizer']}),
  tiktok: Object.freeze({categories: ['852744'], fields: ['markets', 'products']}),
  walmart: Object.freeze({categories: ['1229749_7431192_3406177'], keywords: ['storage organizer']}),
  shopee: Object.freeze({categories: ['11011300'], fields: ['markets', 'products']}),
  temu: Object.freeze({categories: ['1723']}),
});

/** 观察名单和复查快照的默认落点（audit/track-picks.mjs 写的；测试用 opts 指到临时目录，这里只读不写） */
export const WATCH_FILE = resolvePath(repoRoot, 'out/audit/picks-watchlist.json');
export const SNAP_FILE = resolvePath(repoRoot, 'out/audit/picks-watch-snapshots.jsonl');
