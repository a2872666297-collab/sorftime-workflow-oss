// run-output-stage.mjs — 蓝海：输出目录/记分牌、候选快照与落盘文件（从 blueocean.mjs 拆出，行为不变）
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {mod} from './run-paths.mjs';

/** 记分牌登记 + 当日输出目录（重跑顺延 -2/-3；--mode 带后缀） */
export async function prepareOutput(ctx) {
  const {REPO, picks, log} = ctx;
  // 输出：同一天同一个种子重跑不覆盖上一轮（自动顺延 -2 / -3）
  // 打了 --mode 的目录多带一个后缀，三档的产物不混在一个抽屉里
  const day = new Date().toISOString().slice(0, 10);
  // 验证闭环（2026-12-11）：候选登记进观察名单（0 积分），2–3 周后复查涨跌。
  // 这不是"验证完了"，是把"以后能不能证明"这一步接进管线，别每轮出完就丢。
  let scoreboard;
  try {
    const {watchItemsFromPicks, mergeWatchlist, watchItemsOf, watchlistEnvelope} = await import(
      mod('selection-engine/audit/pick-scoreboard.mjs')
    );
    const WATCH = join(REPO, 'out/audit/picks-watchlist.json');
    // 2026-12-14：读写统一走 pick-scoreboard 的信封函数（{updatedAt, items}）。以前这里直接写裸数组，
    // 把 track-picks 写的信封顶掉，心跳 12-12~12-14 连着三天报"观察名单读不懂"；读的时候认信封也认早期裸数组，别把老条目丢了。
    const existing = watchItemsOf(existsSync(WATCH) ? JSON.parse(readFileSync(WATCH, 'utf8')) : null) ?? [];
    const items = watchItemsFromPicks({
      day,
      leads: picks.map((p) => ({
        id: p.asin,
        platform: 'amazon',
        title: p.title,
        price: p.price,
        sales: p.sales,
        reviews: p.reviews,
        headroom: {tier: p.headroomTier ?? null},
      })),
    });
    const merged = mergeWatchlist(existing, items);
    writeFileSync(WATCH, watchlistEnvelope(merged));
    scoreboard = {
      registered: items.length,
      total: merged.length,
      file: WATCH,
      recheckCommand: 'node selection-engine/audit/track-picks.mjs --check',
    };
    log(`   记分牌：登记 ${items.length} 个（观察名单共 ${merged.length} 个），2–3 周后复查`);
  } catch (e) {
    scoreboard = {error: String(e?.message ?? e).slice(0, 120)};
  }
  const dirMode = ctx.MODE ? `-${ctx.MODE}` : '';
  let outDir = join(REPO, 'out/blueocean', `${day}-${ctx.SITE}-${ctx.SEED_TAG}${dirMode}`);
  let dupN = 2;
  while (existsSync(outDir)) {
    outDir = join(REPO, 'out/blueocean', `${day}-${ctx.SITE}-${ctx.SEED_TAG}${dirMode}-${dupN}`);
    dupN += 1;
  }
  mkdirSync(outDir, {recursive: true});
  return {day, scoreboard, dirMode, outDir, dupN};
}

/** 专利复核快照、淘汰留痕、重复报价核查与 candidates.jsonl 落盘 */
export function writePreCandidateFiles(ctx, {outDir}) {
  const {DROP_LOG, picks, candidateData} = ctx;
  if (DROP_LOG.length) {
    writeFileSync(join(outDir, 'drops.jsonl'), `${DROP_LOG.map((x) => JSON.stringify(x)).join('\n')}\n`, 'utf8');
  }
  // PR-A：候选完整数据单独落一份 jsonl（人工复核/续接按 ASIN 读）
  // 同一个 1688 offer 被多个不同候选共用 → 大概率错配（例如戒指展示架用了首饰收纳盒的报价）；
  // 不悄悄当同款，写进 supplyGaps，让人拿图片/规格去核。
  {
    const byOffer = new Map();
    for (const p of picks) {
      const qid = p.account?.quote?.id;
      if (!qid) continue;
      if (!byOffer.has(qid)) byOffer.set(qid, []);
      byOffer.get(qid).push(p);
    }
    for (const [qid, users] of byOffer) {
      if (users.length < 2) continue;
      const names = users.map((x) => `${x.asin}「${String(x.title ?? '').slice(0, 24)}」`).join('、');
      for (const p of users) {
        p.account = {
          ...p.account,
          duplicateQuote: true,
          supplyGaps: [
            ...(p.account?.supplyGaps ?? []),
            `同一个 1688 offer ${qid} 被 ${users.length} 个不同候选共用（${names}）：不像同款，疑似错配，必须按图片/规格重新找货`,
          ],
        };
        const cd = candidateData.find((x) => x.asin === p.asin);
        if (cd) cd.account = p.account;
      }
    }
  }
  writeFileSync(
    join(outDir, 'candidates.jsonl'),
    `${candidateData.map((x) => JSON.stringify(x)).join('\n')}\n`,
    'utf8',
  );
}

/** 方案指纹终检 + blueocean.json / evidence-index.json 落盘 */
export function writeResultFiles(ctx, {outDir, result, evidenceIndex}) {
  const finalizedPlan = {
    version: 1,
    directions: result.directions,
    gates: result.gates,
    inputs: result.inputs,
    profile: result.profile,
    policy: result.policy,
  };
  if (ctx.attemptSignature(finalizedPlan) !== ctx.LEGACY_SIGNATURE) {
    throw new Error('无进展重复闸不变量破坏：开工前的方案指纹与实际报告字段不一致，本次不能记入台账');
  }
  writeFileSync(join(outDir, 'blueocean.json'), `${JSON.stringify(result, null, 1)}\n`);
  writeFileSync(join(outDir, 'evidence-index.json'), `${JSON.stringify(evidenceIndex, null, 1)}\n`);
}

/** 写 blueocean.md（逐字保持原 join('\n') 无尾换行） */
export function writeMarkdownReport(outDir, lines) {
  writeFileSync(join(outDir, 'blueocean.md'), lines.join('\n'));
}
