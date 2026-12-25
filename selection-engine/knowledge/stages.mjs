// knowledge/stages.mjs — 环节剧本
//
// 把"选品那套"（判据线 → 三档结论 → 动作 → 退出条件）抽象成通用剧本，
// 让其他环节（listing / 广告 / 关键词 / 评论 …）不只是一堆数据：
//   每个环节 = 一个问题 + 几条判据线（带出处）+ 三档结论 + 该改什么 + 什么时候撤。
//
// 纪律（与 playbooks.mjs 一致）：
//   ① 每条线必须有 kind（否决/参考）、caliber、source、basis（凭什么）、how（缺数据去哪核）；
//   ② 阈值只许三种来源：平台官方规则 / 已登记的知识库 / 自己定的线（必须在 basis 里写明"自己定的"）；
//   ③ 缺数据一律 unknown：不当通过也不当否决，进"你去核这几条"；
//   ④ 环节只覆盖"接口上真拿得到"的数据，拿不到的写进 unreachable，不假装能判。

import {LISTING_STAGE} from './stages/listing.mjs';
import {KEYWORDS_STAGE} from './stages/keywords.mjs';
import {ADS_STAGE} from './stages/ads.mjs';
import {REVIEWS_STAGE} from './stages/reviews.mjs';
import {PRICING_STAGE} from './stages/pricing.mjs';
import {COMPETITION_STAGE} from './stages/competition.mjs';
import {LAUNCH_STAGE} from './stages/launch.mjs';
import {REPLENISH_STAGE} from './stages/replenish.mjs';
import {BRAND_STAGE} from './stages/brand.mjs';
import {CROSS_PLATFORM_STAGE} from './stages/cross-platform.mjs';
import {COMPLIANCE_STAGE} from './stages/compliance.mjs';
import {SOCIAL_STAGE} from './stages/social.mjs';
import {TEMU_PRICING_STAGE} from './stages/temu-pricing.mjs';

/** 主线环节清单（接口上能做的 + 明确做不到的） */
export const STAGES = Object.freeze({
  listing: LISTING_STAGE,
  keywords: KEYWORDS_STAGE,
  ads: ADS_STAGE,
  reviews: REVIEWS_STAGE,
  pricing: PRICING_STAGE,
  competition: COMPETITION_STAGE,
  launch: LAUNCH_STAGE,
  replenish: REPLENISH_STAGE,
  brand: BRAND_STAGE,
  crossplatform: CROSS_PLATFORM_STAGE,
  compliance: COMPLIANCE_STAGE,
  social: SOCIAL_STAGE,
  temuPricing: TEMU_PRICING_STAGE,
});

export const STAGE_KEYS = Object.freeze(Object.keys(STAGES));

/** 按 key 或编号找环节 */
export function findStage(keyOrNum) {
  if (keyOrNum === undefined || keyOrNum === null || keyOrNum === '') return null;
  const s = String(keyOrNum);
  return STAGES[s] ?? Object.values(STAGES).find((x) => String(x.num) === s) ?? null;
}
