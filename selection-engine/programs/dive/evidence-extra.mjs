// programs/dive/evidence-extra.mjs — 深挖扇出组 B：Reddit/图搜/品牌/AI/买家提问/评论/专利/带货（平台函数由入口注入）
import {
  analyzeCustomersSay,
  analyzeRedditPosts,
  applyLocalRelevance,
  toRedditRows,
} from '../../analyzers/demand-evidence.mjs';
import {redditInput, runTask, summarizeRedditRelevance} from '../../local/tasks.mjs';
import {mainImageOf} from '../select/adapters/common.mjs';
import {
  buildPatentRelevanceInput,
  patentRelevanceMap,
  summarizePatentRelevance,
} from '../../compliance/patent-relevance.mjs';
import {summarizeAuthors, summarizeVideoEvidenceWith} from './helpers.mjs';
import {brandProfileOf, imageRivalOf} from './presenters.mjs';

export function buildExtraEvidenceBranches(state, deps) {
  const {
    adapter,
    platform,
    options,
    id,
    keyword,
    site,
    product,
    listingContent,
    asOf,
    caps,
    day,
    deep,
    call,
    log,
    socialKeyword,
    errors,
    useLocal,
  } = state;
  return {
    ...(socialKeyword
      ? {
          reddit: async () => {
            let redditRaw = null;
            let parsed = await call(
              'reddit',
              async () => {
                redditRaw = await deps.redditSearch(socialKeyword, {page: 1});
                return analyzeRedditPosts(redditRaw, {keyword: socialKeyword});
              },
              {
                ok: false,
                keyword: socialKeyword,
                missing: ['redditPosts'],
                note: `Reddit 取数失败：${errors.at(-1)?.error ?? ''}`,
              },
            );
            if (parsed?.ok && useLocal) {
              const input = redditInput(toRedditRows(redditRaw), socialKeyword);
              if (input.posts.length) {
                const res = await runTask('reddit-relevance', input);
                if (res.ok) {
                  parsed = applyLocalRelevance(parsed, summarizeRedditRelevance(res));
                  const s = parsed.localRelevance;
                  log(
                    `Reddit 相关性：🟢 本地模型判 ${s.judged} 条，真实购买/使用 ${s.evidence} 条（丢弃 ${s.dropped.length} 条不合格输出）`,
                  );
                } else {
                  log(`Reddit 相关性：本地模型没判成（${res.errors?.[0] ?? '未知'}），退回宽/严词口径`);
                }
              }
            }
            return parsed;
          },
        }
      : {}),
    // 图找同款（2026-12-09 接，命令行通道独有）：拿本品主图在亚马逊上搜相似品。按图比按词准，小众款按类目盘不出同款的，
    // 这一节给得出"同款局面"。异步任务约 5 分钟、提交一步计费，所以默认不跑：--image-similar 才跑
    ...(platform === 'amazon' && options.imageSimilar && typeof adapter.getSimilarByImage === 'function'
      ? {
          imageSimilar: () =>
            call(
              'imageSimilar',
              async () => {
                // 主图：商品行带了就用，没带用已经取回来的 Listing 内容里的，再没有才单独取一次（当天缓存，不重复花）
                const imageUrl =
                  mainImageOf(product) ??
                  (Array.isArray(listingContent?.main_image) ? (listingContent.main_image[0] ?? null) : null) ??
                  (typeof adapter.getMainImage === 'function' ? await adapter.getMainImage(id) : null);
                if (!imageUrl) {
                  return {
                    ok: false,
                    taskId: null,
                    status: null,
                    statusLabel: null,
                    rows: [],
                    reason: '没拿到本品主图，图搜没跑',
                    polls: 0,
                  };
                }
                return imageRivalOf(await adapter.getSimilarByImage(imageUrl), {selfId: id, asOf});
              },
              null,
            ),
        }
      : {}),
    // 品牌画像（2026-12-09 接，命令行通道的端点）：本品品牌名下铺了多少品、谁在卖、铺在哪些类目。--brand-profile 才跑
    ...(platform === 'amazon' && options.brandProfile && typeof adapter.getBrandProfile === 'function'
      ? {
          brandProfile: () =>
            call(
              'brandProfile',
              async () => {
                const name = String(product?.brand ?? '').trim();
                if (!name) {
                  return {
                    ok: false,
                    reason: '本品没有品牌名，品牌画像没查',
                    brand: null,
                    productCount: 0,
                    sellers: [],
                    categories: [],
                    subCategories: [],
                    products: [],
                    reported: null,
                  };
                }
                return brandProfileOf(await adapter.getBrandProfile(name), {
                  selfId: id,
                  selfSales: product?.salesMonthly ?? null,
                });
              },
              null,
            ),
        }
      : {}),
    // 平台 AI 解读（2026-12-09 接，命令行通道的端点）：平台给这个品写的一份解读，约 5 分钟生成、提交一步计费。--ai-report 才跑
    ...(platform === 'amazon' && options.aiReport && typeof adapter.getAiReport === 'function'
      ? {
          aiReport: () =>
            call('aiReport', () => adapter.getAiReport(id, {monthlySales: product?.salesMonthly ?? null}), null),
        }
      : {}),
    // 买家会问什么（2026-12-09 接，命令行通道独有）：平台助手收到的提问，差评之外的另一条买家原声。--buyer-questions 才跑
    ...(platform === 'amazon' && options.buyerQuestions && typeof adapter.getBuyerQuestions === 'function'
      ? {buyerQuestions: () => call('buyerQuestions', () => adapter.getBuyerQuestions(id), null)}
      : {}),
    // 平台给的财务测算指令（product_financial_analysis，2026-12-15 接入）：只回指令框架，不是算好的账；
    // 显式 --financial-instructions 才查，档案里另存全文、不进本工作流的算账
    ...(platform === 'amazon' && options.financialInstructions && typeof adapter.getFinancialInstructions === 'function'
      ? {
          financialInstructions: () =>
            call(
              'financialInstructions',
              () => adapter.getFinancialInstructions(product?.title ?? keyword ?? String(id)),
              null,
            ),
        }
      : {}),
    ...(!options.noSocial && platform === 'amazon'
      ? {
          customersSay: () =>
            call(
              'customersSay',
              async () =>
                deep(day, 'customers-say', id, async () =>
                  analyzeCustomersSay(await deps.fetchCustomersSay(id, {site})),
                ),
              null,
            ),
        }
      : {}),
    // 2026-12-16：买家评论原文（Both，一页最多100条）——用来核什么件数/材质/用途的买家原话。
    // 它不替代样本或法律判断，只给 listing 属性与标题的冲突提供第三方实证。
    ...(platform === 'amazon' && options.reviews
      ? {
          buyerReviewText: () =>
            call(
              'buyerReviewText',
              () =>
                deep(day, 'product-reviews-both-p1', id, () =>
                  typeof adapter.getProductReviews === 'function'
                    ? adapter.getProductReviews(id, {reviewType: 'Both', page: 1})
                    : deps.fetchProductReviews(id, {site, reviewType: 'Both', page: 1}),
                ),
              null,
            ),
        }
      : {}),
    // 专利检索是深挖里最贵的一次调用：默认照旧查（带了关键词就查），--no-patent 明确不查。
    // 2026-12-10 接通法律状态：checkPatent 多传一个 statusLookups，内部逐件调 patent_request（带 refresh:true）
    // 把"命中 N 条"核成"其中 X 条有效 / Y 条过期 / 其余未核实"；0 = 不核（老行为）。
    ...(caps.patent && keyword && !options.noPatent && typeof adapter.checkPatent === 'function'
      ? {
          checkPatent: () =>
            call('checkPatent', () => {
              const lookups = Math.max(0, Number(options.patentLegalLookups ?? 0) || 0);
              if (lookups <= 0) return adapter.checkPatent(keyword);
              const productTitle = String(product?.title ?? '').trim();
              // 2026-12-18：关键词命中先按标题筛相关再核法律状态（跟蓝海关键词专利闸同一套 AI 复核口径）；
              // AI 没跑成/没开本地模型时回调返回 applied:false，screenIpRisk 退回标题实词口径，不核无关的最新专利。
              const relevanceOf = async ({productTitle: title, hits}) => {
                if (!useLocal) return {applied: false, error: '本地模型已关闭'};
                const prepared = buildPatentRelevanceInput(title, hits);
                if (!prepared.input.hits.length) return {applied: false, error: '命中没有标题'};
                const res = await runTask('patent-relevance', prepared.input);
                if (!res?.ok)
                  return {applied: false, error: (res?.errors ?? []).slice(0, 2).join('；') || '相关性复核没跑成'};
                const map = patentRelevanceMap(res, prepared.byId);
                const summary = summarizePatentRelevance({byId: prepared.byId, map, res, hits});
                if (!summary.applied) return {applied: false, error: 'AI 没有给出有效判定'};
                log(
                  `专利相关性：AI 读了 ${summary.judged} 条标题（同品 ${summary.same} / 相关 ${summary.related} / 无关 ${summary.unrelated}）`,
                );
                return {applied: true, byNo: map, summary};
              };
              return adapter.checkPatent(keyword, {statusLookups: lookups, productTitle, relevanceOf});
            }),
        }
      : {}),
    ...(platform === 'tiktok' && options.videos
      ? {
          videos: () =>
            call(
              'videos',
              async () => {
                const res = await deep(day, 'videos', String(id), () =>
                  deps.tiktok.videoSearchFromName({queryType: 2, name: String(id), page: 1, site}),
                );
                const out = summarizeVideoEvidenceWith(res.videos ?? [], res.error ?? null, deps.summarizeVideos);
                const vids = res.videos ?? [];
                // 点开播放最高的 3 条看详情（tiktok_video_request）：挂车商品、播放/互动、话题
                out.details = [];
                for (const v of [...vids]
                  .filter((x) => x?.id)
                  .sort((a, b) => (b.metrics?.views ?? 0) - (a.metrics?.views ?? 0))
                  .slice(0, 3)) {
                  try {
                    const d = await deep(day, 'video-detail', String(v.id), () =>
                      deps.tiktok.videoRequest(String(v.id), {site}),
                    );
                    out.details.push({id: String(v.id), video: d?.video ?? null, error: d?.error?.detail ?? null});
                  } catch (err) {
                    out.details.push({id: String(v.id), error: String(err?.message ?? err).slice(0, 80)});
                  }
                }
                // 话题标签统计（tiktok_video_tag_search）：拿视频里出现最多的话题查
                const counts = new Map();
                for (const v of vids) for (const t of v.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
                const topTag = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
                if (topTag) {
                  try {
                    const r = await deep(day, 'tag', topTag, () =>
                      deps.tiktok.videoTagSearch({tagName: topTag, page: 1, site}),
                    );
                    out.tag = {tag: topTag, count: r?.count ?? 0, top: (r?.tags ?? []).slice(0, 3)};
                  } catch (err) {
                    out.tag = {tag: topTag, error: String(err?.message ?? err).slice(0, 80)};
                  }
                } else {
                  out.note = `${out.note ?? ''}；视频行里没有话题标签，没查话题统计`;
                }
                return out;
              },
              null,
            ),
        }
      : {}),
    ...(platform === 'tiktok' && options.creators
      ? {
          creators: () =>
            call(
              'creators',
              async () => {
                const res = await deep(day, 'creators', String(id), () =>
                  deps.tiktok.authorSearchFromName({queryType: 2, name: String(id), page: 1, site}),
                );
                return summarizeAuthors(res.authors ?? [], res.error ?? null);
              },
              null,
            ),
        }
      : {}),
    // TikTok 品牌：商品行有品牌名就按品牌搜（tiktok_brand_search_from_name），看这个牌子在卖什么
    ...(platform === 'tiktok'
      ? {
          brand: () =>
            call(
              'brand',
              async () => {
                const brand = String(product?.brand ?? '').trim();
                if (!brand) return {brand: null, note: '商品行没有品牌名，没查品牌'};
                const res = await deep(day, 'brand', brand, () =>
                  deps.tiktok.brandSearchFromName({queryType: 2, name: brand, page: 1, site}),
                );
                const rows = Array.isArray(res?.data) ? res.data : [];
                return {brand, count: rows.length, top: rows.slice(0, 3)};
              },
              null,
            ),
        }
      : {}),
  };
}
