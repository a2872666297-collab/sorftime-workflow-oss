// run-extras.mjs — 蓝海：商标版权人工签收、商标公开检索、买家原声、按图找同款（从 blueocean.mjs 拆出，行为不变）
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {refreshDemandForPicks} from './demand-analysis.mjs';

export async function runExtras(ctx, candidateData) {
  const {
    SITE,
    TRADEMARK_CHECK,
    OWN_BRANDS,
    BUYER_VOICE_N,
    SAME_GOODS_IMAGE_N,
    REPO,
    picks,
    log,
    stats,
    ipManualOf,
    IP_MANUAL_DIR,
    suggestedNiceClasses,
    searchTrademarks,
    assessTrademarkHits,
    callCapability,
    amazonAdapter,
    imageRivalStructure,
    sameStyleKind,
    isBudgetStopError: isBudgetStop,
  } = ctx;

  // 商标 / 版权：没有接口，只能人工签收；没签收的留在候选里但标"待核"，不算可做。
  const ipManual = {cleared: 0, pending: 0, dir: join(REPO, IP_MANUAL_DIR)};
  for (const p of picks) {
    p.ipManual = ipManualOf(p.asin, {dir: ipManual.dir});
    if (p.ipManual.cleared) ipManual.cleared += 1;
    else ipManual.pending += 1;
  }

  // 商标公开检索（2026-12-15）：列表品牌是竞品品牌，在册与否属于常识信息（私标本来就要用自己的品牌）；
  // 真正要查的是卖家自己的品牌名（--seller-brand，可逗号分隔）。不是 clearance、不是法律意见。
  if (TRADEMARK_CHECK) {
    for (const p of picks) {
      const brand = String(p.brand ?? '').trim();
      if (!brand) {
        p.trademark = {ok: false, error: 'listing 没有品牌字段'};
        continue;
      }
      const classes = suggestedNiceClasses(p.title ?? '');
      const sr = await searchTrademarks({mark: brand, status: 'live', size: 20});
      if (!sr.ok) {
        p.trademark = {ok: false, brand, classes, source: 'USPTO tmsearch（公开库，非官方 API）', error: sr.error};
        log(`   商标 ${p.asin} ${brand}：没查成（${sr.error}）`);
      } else {
        const a = assessTrademarkHits({mark: brand, hits: sr.hits, niceClasses: classes});
        p.trademark = {
          ok: true,
          brand,
          classes,
          total: sr.total,
          liveCount: a.liveCount,
          exactLive: a.highRisk.slice(0, 5).map((r) => ({
            serial: r.serial,
            wordmark: r.wordmark,
            classes: r.classes,
            owner: r.owner?.slice(0, 1),
            status: r.status,
          })),
          containsLive: a.mediumRisk
            .slice(0, 3)
            .map((r) => ({serial: r.serial, wordmark: r.wordmark, classes: r.classes, status: r.status})),
          note: a.highRisk.length
            ? '列表品牌是竞品在 USPTO 注册的商标（正常私标应换自己的品牌，不能复用它的品牌/logo）'
            : a.liveCount
              ? '有在册近似/相关商标，人工核'
              : '在册库未检出同名商标（不是 clearance）',
          source: 'USPTO tmsearch（公开库，非官方 API）',
          at: new Date().toISOString(),
        };
        log(`   商标 ${p.asin} ${brand}：在册命中 ${a.liveCount}｜同名 ${a.highRisk.length}`);
      }
      // 重点：卖家自己的品牌名
      p.ownBrands = [];
      for (const ob of OWN_BRANDS) {
        if (ob.toLowerCase() === brand.toLowerCase()) {
          p.ownBrands.push({ok: false, brand: ob, error: '与竞品列表品牌同名：私标不能沿用竞品品牌'});
          continue;
        }
        const osr = await searchTrademarks({mark: ob, status: 'live', size: 20});
        if (!osr.ok) {
          p.ownBrands.push({ok: false, brand: ob, error: osr.error});
          log(`   自有品牌商标 ${p.asin} ${ob}：没查成（${osr.error}）`);
          continue;
        }
        const oa = assessTrademarkHits({mark: ob, hits: osr.hits, niceClasses: classes});
        p.ownBrands.push({
          ok: true,
          brand: ob,
          total: osr.total,
          liveCount: oa.liveCount,
          exactLive: oa.highRisk
            .slice(0, 5)
            .map((r) => ({serial: r.serial, wordmark: r.wordmark, classes: r.classes, status: r.status})),
          containsLive: oa.mediumRisk
            .slice(0, 3)
            .map((r) => ({serial: r.serial, wordmark: r.wordmark, classes: r.classes, status: r.status})),
          note: oa.highRisk.length
            ? '你的品牌名有同名在册商标：换名，或找律师看是否能注册/使用'
            : oa.liveCount
              ? '有近似/相关在册商标，人工核'
              : '未检出同名在册商标（不是 clearance）',
        });
        log(`   自有品牌商标 ${p.asin} ${ob}：在册命中 ${oa.liveCount}｜同名 ${oa.highRisk.length}`);
      }
      try {
        const td = join(REPO, 'out/trademark-evidence');
        mkdirSync(td, {recursive: true});
        writeFileSync(
          join(td, `${p.asin}.json`),
          `${JSON.stringify({...p.trademark, ownBrands: p.ownBrands}, null, 1)}\n`,
          'utf8',
        );
      } catch {
        /* 证据落盘失败不拦跑 */
      }
    }
  }

  // 买家原声（默认关，--buyer-voice=N）：每个 1 次调用。
  // 接口对评论太少的品会回"No relevant data."——那是"没有汇总"，不是接口坏了，分开写。
  const buyerVoice = {limit: BUYER_VOICE_N, checked: 0, stopped: null};
  if (BUYER_VOICE_N > 0 && picks.length) {
    for (const p of picks.slice(0, Math.min(BUYER_VOICE_N, picks.length))) {
      const left = stats().remaining;
      if (left !== null && left < 2) {
        buyerVoice.stopped = `剩下的调用只有 ${left} 次，不够查买家原声`;
        break;
      }
      try {
        const r = await callCapability(amazonAdapter, 'product.customersSay', p.asin, {site: SITE});
        p.buyerVoice = {summary: r.summary, totals: r.totals, topics: (r.topics ?? []).slice(0, 5)};
        buyerVoice.checked += 1;
      } catch (e) {
        if (isBudgetStop(e)) {
          buyerVoice.stopped = String(e.message ?? '').split('\n')[0];
          break;
        }
        p.buyerVoice = {
          none: true,
          reason:
            e?.code === 'NO_DATA' ? '评论太少，平台不给汇总（不是接口坏了）' : String(e?.message ?? e).slice(0, 100),
        };
      }
    }
  }
  if (BUYER_VOICE_N > 0 && picks.length) {
    // 2026-12-17：原声在 demand 初次生成之后才取回，取完必须重算并同步快照；
    // 否则 evidence-index 会永远保留"没查买家原声"的旧需求对象。
    refreshDemandForPicks(picks, candidateData);
  }

  // 按图找同款（默认关，--same-goods-image=N）：走 CLI 异步任务，每个约 5 分钟。
  // 只回相似品，不回月销和上架日期——"卖不卖得动、新面孔"盘不出来，不拿 0 顶。
  const sameGoodsImage = {limit: SAME_GOODS_IMAGE_N, checked: 0, stopped: null};
  if (SAME_GOODS_IMAGE_N > 0 && picks.length) {
    for (const p of picks.slice(0, Math.min(SAME_GOODS_IMAGE_N, picks.length))) {
      const img = p.image ?? p.signals?.imageUrl ?? null;
      if (!img) {
        p.sameGoodsImage = {ok: false, reason: '没有主图，图搜不了'};
        continue;
      }
      try {
        const r = await callCapability(amazonAdapter, 'cli.imageSimilar', {
          image: img,
          site: SITE,
          maxPolls: 8,
          pollMs: 15000,
        });
        const st = imageRivalStructure(r.rows ?? [], {excludeId: p.asin});
        p.sameGoodsImage = {
          ok: Boolean(r.ok),
          reason: r.reason ?? null,
          rows: (r.rows ?? []).length,
          maxReviews: st.maxReviews ?? null,
          kind: sameStyleKind(st)?.kind ?? null,
          top: (st.top ?? []).slice(0, 5),
        };
        sameGoodsImage.checked += 1;
      } catch (e) {
        p.sameGoodsImage = {ok: false, reason: String(e?.message ?? e).slice(0, 120)};
      }
    }
  }
  return {ipManual, buyerVoice, sameGoodsImage};
}
