// route-acceptance.mjs — 入口验收：10 个卖家真实问法，跑一遍看计划对不对（2026-12-02）
//
// 这不是单元测试的替代，是"卖家视角"的验收：卖家会怎么说话、我们给出什么计划。
// 每个 case 都有明确期望，跑出来不通过就是入口有问题，不许靠"看着差不多"。
//
// 用法：node selection-engine/programs/route-acceptance.mjs
import {plan} from './route.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

/** @type {{name:string, says:string, flags:object, expect:object}[]} */
export const CASES = Object.freeze([
  {
    name: '什么都不说',
    says: '在吗',
    flags: {},
    expect: {fallback: true, stages: [1], maxQuestions: 2},
  },
  {
    name: '问要多少钱',
    says: '这个品要多少钱，帮我算算',
    flags: {id: 'B0GMFM5TYL'},
    expect: {money: true},
  },
  {
    name: '只说要选品',
    says: '帮我选品',
    flags: {},
    expect: {fallback: false, stages: [1], playbook: true, maxQuestions: 2},
  },
  {
    name: '说做精品但没给预算',
    says: '我做精品的，帮我选几个',
    flags: {mode: '精品'},
    expect: {mode: '精品', fitOk: false, hasBothPaths: true},
  },
  {
    name: '说做精铺且给了预算',
    says: '我做精铺，预算三千美金',
    flags: {mode: '精铺', 'capital-cap': 3000},
    expect: {mode: '精铺', fitOk: true, level: 'L2'},
  },
  {
    name: '丢亚马逊链接问能不能做',
    says: '这个能不能做 https://www.amazon.com/dp/B0GMFM5TYL',
    flags: {},
    expect: {linkOk: true, platform: 'amazon', stages: [2, 12]},
  },
  {
    name: '问 listing 为什么没单',
    says: '我的 listing 为什么没单',
    flags: {id: 'B0GMFM5TYL'},
    expect: {stages: [2, 3, 5, 6]},
  },
  {
    name: '问广告 ACOS',
    says: '广告 ACOS 太高了怎么办',
    flags: {id: 'B0GMFM5TYL'},
    expect: {stages: [4]},
  },
  {
    name: '问要不要扩平台',
    says: '要不要扩到 Temu',
    flags: {id: 'B0GMFM5TYL', keyword: 'utensil holder'},
    expect: {stages: [10]},
  },
  {
    name: '问专利风险',
    says: '这个有没有专利风险',
    flags: {id: 'B0GMFM5TYL'},
    expect: {stages: [12]},
  },
  {
    name: '问 Temu 上什么好卖',
    says: 'Temu 上什么好卖',
    flags: {},
    expect: {platform: 'temu', fallback: false},
  },
  {
    name: '短链',
    says: '看看这个 https://amzn.to/3xyz',
    flags: {},
    expect: {linkOk: false, shortLink: true},
  },
  {
    name: '说想做某个类目',
    says: '我想做收纳类目，帮我看看',
    flags: {},
    expect: {stages: [1], term: '收纳'},
  },
  {
    name: '说看看某个品类',
    says: '看看厨房这个品类行不行',
    flags: {},
    expect: {stages: [1], term: '厨房'},
  },
  {
    name: '一句话两个问题',
    says: '我的 listing 为什么没单，广告 ACOS 也高',
    flags: {id: 'B0GMFM5TYL'},
    expect: {stages: [2, 3, 5, 6, 4], secondary: true},
  },
  {
    name: '说做多个平台',
    says: '我亚马逊和 TikTok 都做，帮我选品',
    flags: {},
    expect: {stages: [1], platform: 'amazon', others: ['tiktok']},
  },
  {
    name: '说方向词',
    says: '帮我找fishing line这个方向有什么好做的',
    flags: {},
    expect: {stages: [1], term: 'fishing line'},
  },
  {
    name: '说目标毛利',
    says: '广告怎么投，我毛利要 30%',
    flags: {id: 'B0GMFM5TYL'},
    expect: {margin: 30},
  },
  {
    name: '说预算',
    says: '我预算一万，帮我选品',
    flags: {},
    expect: {stages: [1], capital: 10000, level: 'L2'},
  },
  {
    name: '对比两个品',
    says: '这两个哪个好 https://www.amazon.com/dp/B0GMFM5TYL https://www.amazon.com/dp/B0CQYDSVY9',
    flags: {},
    expect: {stages: [0, 0]},
  },
  {
    name: '给店铺链接',
    says: '看看这个店 https://www.amazon.com/sp?seller=A294P4X9EWVXLJ',
    flags: {},
    expect: {stages: [0, 11], surface: 'seller'},
  },
  {
    name: '只给商品链接',
    says: '看看这个 https://shopee.sg/Berkley-FireLine-i.111.25605157228',
    flags: {},
    expect: {stages: [2], platform: 'shopee'},
  },
  {
    name: '只说品牌名',
    says: '帮我看看 Anker 这个牌子',
    flags: {},
    expect: {entity: 'Anker', surface: 'seller', maxQuestions: 2},
  },
]);

/**
 * 跑一组验收，返回每个 case 的结果。
 * @returns {{name:string, pass:boolean, got:object, fails:string[]}[]}
 */
export function runAcceptance(cases = CASES) {
  return cases.map((c) => {
    const p = plan(c.says, c.flags);
    const fails = [];
    const e = c.expect;
    const stages = p.steps.map((s) => s.stage.num);
    if (e.stages && JSON.stringify(stages) !== JSON.stringify(e.stages))
      fails.push(`环节应 ${e.stages.join('/')}，实际 ${stages.join('/')}`);
    if (e.fallback !== undefined && p.fallback !== e.fallback)
      fails.push(`fallback 应 ${e.fallback}，实际 ${p.fallback}`);
    if (e.maxQuestions !== undefined && p.questions.length > e.maxQuestions)
      fails.push(`问题数 ${p.questions.length} > ${e.maxQuestions}`);
    if (e.mode) {
      const check = p.playbook?.check;
      if (!check) fails.push('没做打法适配检查');
      else {
        if (check.mode !== e.mode) fails.push(`打法应 ${e.mode}，实际 ${check.mode}`);
        if (e.fitOk !== undefined && check.ok !== e.fitOk) fails.push(`打法适配应 ${e.fitOk}，实际 ${check.ok}`);
        if (e.hasBothPaths && check.options.length < 2) fails.push('条件不够时要给两条路');
      }
    }
    if (e.playbook && !p.playbook?.recommend) fails.push('应该给打法推荐');
    if (e.level && p.level !== e.level) fails.push(`画像级别应 ${e.level}，实际 ${p.level}`);
    if (e.linkOk !== undefined) {
      const ok = Boolean(p.link?.ok);
      if (ok !== e.linkOk) fails.push(`链接解析应 ${e.linkOk}，实际 ${ok}`);
    }
    if (e.shortLink) {
      const q = p.questions.join(' ');
      if (!/短链/.test(q)) fails.push('短链要提示"点开复制完整链接"');
    }
    if (e.platform && p.profile.platform !== e.platform) fails.push(`平台应 ${e.platform}，实际 ${p.profile.platform}`);
    if (e.term && p.term !== e.term) fails.push(`类目词应 ${e.term}，实际 ${p.term}`);
    if (e.secondary && !(p.secondaryCount >= 1)) fails.push('两个问题应该被合并');
    if (e.entity && p.entity !== e.entity) fails.push(`品牌/店铺名应 ${e.entity}，实际 ${p.entity}`);
    if (e.others && JSON.stringify(p.platforms?.others ?? []) !== JSON.stringify(e.others))
      fails.push(`第二平台应 ${e.others.join('/')}，实际 ${(p.platforms?.others ?? []).join('/')}`);
    if (e.capital && p.profile.capitalCapUsd !== e.capital)
      fails.push(`预算应 ${e.capital}，实际 ${p.profile.capitalCapUsd}`);
    if (e.money && !p.steps.some((s) => s.stage.num === 9)) fails.push('资金问题要接上环节 9');
    if (e.margin && p.marginTarget !== e.margin) fails.push(`目标毛利应 ${e.margin}，实际 ${p.marginTarget}`);
    if (e.surface && !p.steps.some((s) => s.stage.view === e.surface))
      fails.push(`应该有数据面 ${e.surface} 的体检步骤`);
    return {
      name: c.name,
      says: c.says,
      pass: fails.length === 0,
      fails,
      got: {stages, fallback: p.fallback, questions: p.questions.length, link: p.link?.ok ?? null},
    };
  });
}

/** Markdown 验收表 */
export function renderAcceptance(results = runAcceptance()) {
  const L = ['| 卖家原话 | 环节 | 问题数 | 结果 | 不通过原因 |', '| --- | --- | ---: | --- | --- |'];
  for (const r of results) {
    L.push(
      `| ${r.says} | ${r.got.stages.join('→')} | ${r.got.questions} | ${r.pass ? '✅' : '❌'} | ${r.fails.join('；') || '—'} |`,
    );
  }
  const pass = results.filter((r) => r.pass).length;
  L.push('', `共 ${results.length} 个问法：通过 ${pass}，不通过 ${results.length - pass}`);
  return L.join('\n');
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  const results = runAcceptance();
  console.log(renderAcceptance(results));
  process.exitCode = results.every((r) => r.pass) ? 0 : 1;
}
