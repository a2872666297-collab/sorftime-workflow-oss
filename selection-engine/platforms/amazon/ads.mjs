// amazon/ads.mjs — 竞品广告结构逆向
// product_sp_ad_structure 的 data 有两种形态，实测都出现过（2026-12-07 复核 297 次调用：嵌套 177 次、扁平 30 次）：
//   扁平行：{asin, keyword, ad_group_id, campaign_id, first_record_time, last_record_time}
//   嵌套：  {asin, campaigns:[{campaignId, ad_groups:[{adid, first_record_time, last_record_time, keywords:[…]}]}]}
// 老解析器只认扁平，把嵌套的回包读成了"没有关键词"——一直以为接口没数据。所以先摊平再聚合。
// 价值不在单行，而在聚合：对手开几个 campaign、几个 ad group、每组押什么词，
// 以及 first_record_time 能看出他什么时候新开了广告组。
import {provenance} from '../core/schema.mjs';

/**
 * 两种形态摊平成扁平行。非数组返回空数组（调用方自己决定要不要报错）。
 * keywords 是数组（实测没有字符串形态）；同一关键词在多个 ad group 出现会各占一行，聚合时自己去重。
 */
export function normalizeAdRows(data) {
  const rows = [];
  for (const x of Array.isArray(data) ? data : []) {
    if (Array.isArray(x?.campaigns)) {
      for (const c of x.campaigns) {
        for (const g of Array.isArray(c?.ad_groups) ? c.ad_groups : []) {
          for (const k of Array.isArray(g?.keywords) ? g.keywords : []) {
            if (!k) continue;
            rows.push({
              asin: x.asin ?? null,
              keyword: String(k),
              ad_group_id: g.adid ?? null,
              campaign_id: c.campaignId ?? null,
              first_record_time: g.first_record_time ?? null,
              last_record_time: g.last_record_time ?? null,
            });
          }
        }
      }
    } else if (x?.keyword) {
      rows.push(x);
    }
  }
  return rows;
}

/**
 * @param {Array} rows product_sp_ad_structure 的 data（扁平或嵌套都认）
 * @returns {{campaigns:Array, campaignCount:number, adGroupCount:number, keywordCount:number, asins:string[], newCampaigns:Array, provenance:object}}
 */
export function summarizeAdStructure(rows, {asin, site = 'US'} = {}) {
  if (!Array.isArray(rows)) throw new Error('product_sp_ad_structure 的 data 不是数组');
  const flat = normalizeAdRows(rows);

  const campaigns = new Map();
  const asins = new Set();
  for (const r of flat) {
    if (!r?.campaign_id) continue;
    asins.add(r.asin);
    const cid = r.campaign_id;
    if (!campaigns.has(cid)) {
      campaigns.set(cid, {
        campaignId: cid,
        adGroups: new Map(),
        firstRecord: r.first_record_time,
        lastRecord: r.last_record_time,
        keywordCount: 0,
      });
    }
    const c = campaigns.get(cid);
    c.keywordCount += 1;
    if (r.first_record_time && (!c.firstRecord || r.first_record_time < c.firstRecord))
      c.firstRecord = r.first_record_time;
    if (r.last_record_time && (!c.lastRecord || r.last_record_time > c.lastRecord)) c.lastRecord = r.last_record_time;

    const gid = r.ad_group_id ?? '(none)';
    if (!c.adGroups.has(gid))
      c.adGroups.set(gid, {
        adGroupId: gid,
        keywords: [],
        firstRecord: r.first_record_time,
        lastRecord: r.last_record_time,
      });
    const g = c.adGroups.get(gid);
    if (r.keyword && !g.keywords.includes(r.keyword)) g.keywords.push(r.keyword);
    if (r.first_record_time && (!g.firstRecord || r.first_record_time < g.firstRecord))
      g.firstRecord = r.first_record_time;
  }

  const out = [...campaigns.values()].map((c) => ({
    campaignId: c.campaignId,
    firstRecord: c.firstRecord,
    lastRecord: c.lastRecord,
    keywordCount: c.keywordCount,
    adGroupCount: c.adGroups.size,
    adGroups: [...c.adGroups.values()].map((g) => ({
      adGroupId: g.adGroupId,
      firstRecord: g.firstRecord,
      keywords: g.keywords,
      keywordCount: g.keywords.length,
    })),
  }));

  // 数据窗口只有 90 天（US），所以"最新出现"= 最近在起量/在测新组
  const sorted = [...out].sort((a, b) => String(b.firstRecord ?? '').localeCompare(String(a.firstRecord ?? '')));

  return {
    asin: asin ?? (asins.size === 1 ? [...asins][0] : null),
    relatedAsins: [...asins],
    campaignCount: out.length,
    adGroupCount: out.reduce((s, c) => s + c.adGroupCount, 0),
    keywordCount: flat.length,
    campaigns: out,
    newestCampaigns: sorted.slice(0, 3),
    provenance: provenance('product_sp_ad_structure', {asin, site}),
  };
}
