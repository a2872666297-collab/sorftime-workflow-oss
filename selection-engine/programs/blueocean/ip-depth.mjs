// ip-depth.mjs — IP 调查深度档位（2026-12-15 定义，2026-12-22 接进 blueocean 主流程）
//
// 用户选深度：quick / standard / deep / max。
// 每档只是"查多少"的预设，不改变判定标准；费用来自 Sorftime patent_request 150/件、每次关键词检索 60。
//
// 2026-12-22 接线（--ip-depth=<档位>）：
//   top                 audit/legal-review 的默认取几件（保持 2/5/10/199 原定义不动）
//   blueoceanClaimsTop  blueocean 主流程实际读几件的权利要求：quick 2 / standard 2（= 接线前写死的
//                       slice(0,2)）/ deep 10 / max 199 —— 两处不共用 top，免得改 blueocean 连带改审计默认
//   expandQueries       是否用商品标题短语/同一申请人再做多轮检索（每多一轮 +60 积分）
//   extraQueryCap       扩展检索最多跑几次（不含主词第 1 页）
//   pageCap             每个检索词最多翻到第几页（只有上一页满 30 条才继续）
//   applicantExpand     是否按命中里的申请人再查一轮
//   independentClaims   是否把该专利的**全部独立权利要求**送自动第二遍（false = 只看权利要求 1）
//   designPhotos        每件在权外观设计看几张专利附图（1 = 只用搜索命中带回的那张；0 = 全套）
//   verifyConflicts     法律状态="已过期"但预估到期日在未来时，用公开专利页再核一次状态
//   designExtra         深挖/挖到底：把关键词命中里的 USD 外观设计也列出来（不另花检索费）
//   statusAll           历史字段：审计脚本用它表示"状态核到底"；blueocean 主流程的状态核验范围
//                       仍由 --patent-legal-lookups 决定（默认 all），深度档位不会把它改小。
export const IP_DEPTHS = {
  quick: {
    key: 'quick',
    label: '快速',
    top: 2,
    blueoceanClaimsTop: 2,
    expandQueries: false,
    extraQueryCap: 0,
    pageCap: 1,
    applicantExpand: false,
    independentClaims: false,
    designPhotos: 1,
    statusAll: false,
    verifyConflicts: false,
    designExtra: false,
    costHint: '约 300–500 积分',
    description: '只看最相关的 2 件发明专利、核状态和权利要求 1；不跨检索词、不补外观、不翻页。',
  },
  standard: {
    key: 'standard',
    label: '标准',
    top: 5,
    // 2026-12-22 复评修：blueocean 默认 standard 的读权利要求件数必须等于接线前的 2 件；
    // top 仍是 audit/legal-review 的默认件数（原本就是 5），两处不再共用同一个数。
    blueoceanClaimsTop: 2,
    expandQueries: false,
    extraQueryCap: 0,
    pageCap: 1,
    applicantExpand: false,
    independentClaims: false,
    designPhotos: 1,
    statusAll: false,
    verifyConflicts: false,
    designExtra: false,
    costHint: '约 800–1,200 积分',
    description:
      '看最相关的 5 件发明专利；不做跨检索词补查和状态矛盾复核（默认档）。blueocean 默认只读最相关 2 件的权利要求 1（=接线前行为）。',
  },
  deep: {
    key: 'deep',
    label: '深挖',
    top: 10,
    blueoceanClaimsTop: 10,
    expandQueries: true,
    extraQueryCap: 4,
    pageCap: 2,
    applicantExpand: true,
    independentClaims: true,
    designPhotos: 6,
    statusAll: false,
    verifyConflicts: true,
    designExtra: true,
    costHint: '约 1,500–3,000 积分（扩展检索另计 60/次）',
    description:
      '看最相关的 10 件；用商品标题短语 + 同一申请人多轮检索（最多 4 次扩展、主词/扩展词可翻页）；全部独立权利要求对照；核状态矛盾；每件在权外观看最多 6 张附图；列出关键词命中里的 USD 外观。',
  },
  max: {
    key: 'max',
    label: '挖到底',
    top: 199,
    blueoceanClaimsTop: 199,
    expandQueries: true,
    extraQueryCap: 8,
    pageCap: 3,
    applicantExpand: true,
    independentClaims: true,
    designPhotos: 0,
    statusAll: true,
    verifyConflicts: true,
    designExtra: true,
    costHint: '约 4,000–15,000 积分（按命中数；扩展检索另计 60/次）',
    description:
      '最相关命中全看；商品标题短语 + 同一申请人多轮检索（最多 8 次扩展、可翻到第 3 页）；全部独立权利要求对照；每件在权外观看全套附图；核状态矛盾；列出关键词命中里的 USD 外观。',
  },
};

/** 给未登记 name 回落 standard；返回的是 IP_DEPTHS 里的同一对象。 */
export function ipDepth(name = 'standard') {
  const key = String(name ?? '')
    .trim()
    .toLowerCase();
  return IP_DEPTHS[key] ?? IP_DEPTHS.standard;
}

/** 用户明确给的档位名是否登记过（给错时用于警告，不静默吞掉）。 */
export function ipDepthKeyIsKnown(name) {
  return Object.prototype.hasOwnProperty.call(
    IP_DEPTHS,
    String(name ?? '')
      .trim()
      .toLowerCase(),
  );
}

export function depthTableLines() {
  return [
    '| 档位 | 做什么 | 预估积分 |',
    '| --- | --- | --- |',
    ...Object.values(IP_DEPTHS).map((d) => `| \`${d.key}\`（${d.label}） | ${d.description} | ${d.costHint} |`),
  ];
}
