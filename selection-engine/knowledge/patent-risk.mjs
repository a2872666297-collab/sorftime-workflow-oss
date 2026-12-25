// patent-risk.mjs — 专利风险的判断框架：查什么、命中怎么分级、被判定侵权之后按什么顺序处置。
//
// 2026-11-27 建。为什么需要它：
//   专利这块一直只有**接口**（patent_search_from_keyword / from_image / patent_request），
//   能报"命中 N 条"，但报完就没了——判不了"这算不算风险"，也不知道被判定侵权之后先干嘛。
//   而语料里最贵的一课就是这个：链接被判侵权下架，几千件库存压在 FBA，清不掉、退不回。
//
// 铁律（比什么都重要）：
//   **本文件不给法律结论。** 它只做三件事：整理检索结果、给风险等级、给处置顺序。
//   "这条专利能不能绕""我这个算不算侵权"必须找专利律师——程序说"没风险"不等于没风险。

export const PATENT_AS_OF = '2026-11-27';
export const PATENT_VERSION = 1;

export const PATENT_TYPES = Object.freeze([
  {
    id: 'design',
    label: '外观设计（design patent）',
    what: '保护"长什么样"，看图比对',
    trap: '最容易踩：换个颜色、换个材质但外形接近，仍然可能落入保护范围',
    howSearched: '以图搜专利（patent_search_from_image）比按词搜更接近真实风险',
  },
  {
    id: 'utility',
    label: '实用专利（utility patent）',
    what: '保护"怎么实现"，看权利要求',
    trap: '看不见摸不着：外观完全不同也可能侵犯实用专利',
    howSearched: '按功能与技术关键词搜，命中后必须读权利要求（claims），不能只看标题',
  },
  {
    id: 'trademark',
    label: '商标（不是专利，但同样下架）',
    what: '品牌名、logo、外观识别',
    trap: '标题里带别人的品牌词、图片里有别人的 logo，都算',
    howSearched: 'patent 接口管不了商标：靠 category-rules 的品牌黑名单 + 人工核',
  },
]);

/** 风险等级。注意等级是"处置优先级"，不是法律判断 */
export const RISK_LEVELS = Object.freeze([
  {key: 'unsearched', label: '未检索', meaning: '没查过。**不许写成"无风险"**', action: '先查，再谈这个品能不能做'},
  {
    key: 'clear',
    label: '检索无命中',
    meaning: '在这个词/这张图下没查到相关专利，不等于没有专利',
    action: '可以继续，结论里写"按本次检索未见命中"',
  },
  {
    key: 'watch',
    label: '有命中但已过期/无关',
    meaning: '命中的专利已过保护期，或技术方案明显不同',
    action: '可以继续，但要把命中项列进报告备查',
  },
  {
    key: 'risk',
    label: '有有效命中',
    meaning: '存在仍在保护期内、且方案相关的专利',
    action: '**不做**：先找律师看权利要求，或改设计绕开',
  },
]);

/**
 * 给检索结果定级。
 * @param {{searchDone?:boolean, hits?:number, activeHits?:number, expiredHits?:number}} p
 */
export function assessPatentRisk({searchDone = false, hits = 0, activeHits = 0, expiredHits = 0} = {}) {
  if (!searchDone) {
    const r = RISK_LEVELS.find((x) => x.key === 'unsearched');
    return {...r, ok: false, note: '没查专利就不给"通过"——这是本项目的老规矩'};
  }
  const active = Number(activeHits) || 0;
  const expired = Number(expiredHits) || 0;
  const total = Number(hits) || 0;
  if (active > 0) {
    const r = RISK_LEVELS.find((x) => x.key === 'risk');
    return {
      ...r,
      ok: false,
      active,
      expired,
      total,
      note: `有 ${active} 条仍在保护期内的相关命中：先找专利律师读权利要求，或改设计；程序不下法律结论`,
    };
  }
  if (expired > 0) {
    const r = RISK_LEVELS.find((x) => x.key === 'watch');
    return {
      ...r,
      ok: true,
      active,
      expired,
      total,
      note: `命中 ${total} 条，其中 ${expired} 条已过期或无关：可以继续，但把命中项列进报告备查`,
    };
  }
  const r = RISK_LEVELS.find((x) => x.key === 'clear');
  return {
    ...r,
    ok: true,
    active,
    expired,
    total,
    note: '本次检索未见相关命中。**不等于没有专利**——换个词、换张图再搜一次，并写清检索范围',
  };
}

/**
 * 被判定侵权之后的处置顺序（来自语料里"5000 件库存压 FBA"的案例）。
 * 顺序很重要：先解决链接，再动库存；先算合法性能不能再卖，再谈清货。
 */
export const INFRINGEMENT_PLAYBOOK = Object.freeze([
  {
    step: 1,
    move: '先确认下架原因与范围：是外观、实用专利还是商标；是单条链接还是整个变体族',
    why: '原因不同处置完全不同；把商标问题当外观问题去改设计，白花钱',
  },
  {
    step: 2,
    move: '同时做两件事：申诉材料 + 备选方案（改设计 / 换品）',
    why: '只等申诉会错过窗口；申诉失败时手上要有第二条路',
  },
  {
    step: 3,
    move: '库存先别急着清：确认"还能不能合法卖"',
    why: '侵权品继续卖会把处罚放大；不能卖的前提下清货只是把损失换个地方记',
  },
  {
    step: 4,
    move: '不能卖就比三条路的回收额：移仓重贴标再找合规渠道 / 批发 / 销毁',
    why: '语料里的真实做法是把货转到第三方海外仓重新贴标；但要先算移仓费吃不吃得掉回收额',
  },
  {
    step: 5,
    move: '把这次命中项写进类目黑名单经验，下一批选品先查同名/同款',
    why: '同一个坑踩两次才是真亏',
  },
]);

/**
 * 渲染成单品档案里的专利一节。
 * @param {{searchDone?:boolean, risk?:object, hits?:Array, note?:string}} p
 */
export function renderPatentNotes({searchDone = false, risk = null, hits = [], note = null} = {}) {
  const r = risk ?? assessPatentRisk({searchDone, hits: hits.length});
  const L = [`- 专利风险等级：**${r.label}** —— ${r.meaning}`];
  if (note) L.push(`- ${note}`);
  if (hits.length) {
    L.push(`- 命中 ${hits.length} 条，最相关的几条：`);
    for (const h of hits.slice(0, 5))
      L.push(
        `  - ${h.publicationNo ?? h.id ?? '?'}｜${String(h.title ?? '').slice(0, 60)}｜${h.legalStatus ?? '状态未知'}`,
      );
  }
  L.push('- 口径：本文件**不给法律结论**。检索范围只覆盖美国专利库；"没命中"不等于"没风险"');
  return L;
}

/** 自检：风险等级齐全、仲裁顺序完整、不许出现"保证不侵权"这类话 */
export function patentAudit() {
  const problems = [];
  for (const l of RISK_LEVELS) {
    if (!l.meaning) problems.push(`${l.key} 没写"这个等级是什么意思"`);
    if (!l.action) problems.push(`${l.key} 没写"这个等级该怎么办"`);
  }
  for (const p of INFRINGEMENT_PLAYBOOK) {
    if (!p.why) problems.push(`处置第 ${p.step} 步没写为什么`);
  }
  const text = JSON.stringify([RISK_LEVELS, INFRINGEMENT_PLAYBOOK, PATENT_TYPES]);
  if (/保证不侵权|绝对安全|一定没有问题/.test(text)) problems.push('出现了"保证不侵权"这类话——程序不下法律结论');
  return {ok: problems.length === 0, problems, asOf: PATENT_AS_OF, count: INFRINGEMENT_PLAYBOOK.length};
}
