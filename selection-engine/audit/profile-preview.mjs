// profile-preview CLI — 卖家自述 → 画像/策略/方向建议（离线，0 积分）
//
// 用法：
//   node selection-engine/audit/profile-preview.mjs --text="个人卖家，10万元资金，没有供应链，毛利20%以上"
//   node selection-engine/audit/profile-preview.mjs --json=profile.json [--out=out/profile.md]
//
// 只做解析和预览，不调接口、不跑选品。
import fs from 'node:fs';
import {buildProfileFull} from '../programs/blueocean/profile-parse.mjs';
import {suggestDirections, tabooHits} from '../programs/blueocean/personalize.mjs';
import {TABOO_LABELS} from '../programs/blueocean/profile.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const i = a.indexOf('=');
    return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
  }),
);
let input = {};
if (args.json) {
  input = JSON.parse(fs.readFileSync(String(args.json), 'utf8'));
} else if (args.text) {
  input = {description: String(args.text)};
} else {
  console.error('用法：node selection-engine/audit/profile-preview.mjs --text="卖家自述" 或 --json=profile.json');
  process.exit(2);
}
const {profile, policy, assumptions} = buildProfileFull({site: String(args.site ?? 'US'), ...input});
const site = String(profile.site ?? 'US').toUpperCase();
let bankWords = [];
try {
  const bank = JSON.parse(fs.readFileSync(new URL('../programs/select/word-bank.json', import.meta.url), 'utf8'));
  bankWords = bank?.sites?.[site] ?? (site === 'GB' ? bank?.sites?.US : []) ?? [];
} catch {
  /* 词库缺了就没有建议，不硬造 */
}
const directions = suggestDirections(profile, {
  site,
  words: bankWords,
  isTaboo: (w) => Boolean(tabooHits(profile, w)?.length),
});
profile.suggestedDirections = directions;

const L = [];
L.push('# 卖家画像预览', '');
L.push(`- 站点：${profile.site}｜身份：${profile.identity ?? '没说'}｜角色：${profile.role ?? '没说'}`);
L.push(`- 首批现金：¥${profile.budget.firstOrderCny}｜广告：¥${profile.budget.adCny}`);
L.push(
  `- 能力：供应链 ${profile.capabilities.supplyChain ? '有' : '没有'}｜设计 ${profile.capabilities.design ? '有' : '没有'}｜内容 ${profile.capabilities.content ? '有' : '没有'}｜认证 ${profile.capabilities.certification ? '有' : '没有'}`,
);
L.push(`- 经验：${profile.experience}｜风险：${profile.risk}`);
L.push(
  `- 约束：≤${profile.constraints.maxWeightKg}kg｜起订 ≤${profile.constraints.moqMax} 件｜${profile.constraints.maxVariationCount === null ? '变体数不限（卖家已解锁）' : `变体 ≤${profile.constraints.maxVariationCount} 个`}｜毛利 ≥${profile.goals.minMarginPct}%`,
);
if (profile.taboos.length) L.push(`- 默认不做 / 硬筛：${profile.taboos.map((t) => TABOO_LABELS[t] ?? t).join('、')}`);
if (profile.allowedTaboos.length)
  L.push(`- 卖家已明确解锁：${profile.allowedTaboos.map((t) => TABOO_LABELS[t] ?? t).join('、')}`);
if (profile.description) L.push(`- 自述：${profile.description}`);
if (assumptions.length) L.push('', `**默认/自述来源**：${assumptions.join('；')}`);
L.push('', '## 策略（画像算出来的线）', '');
L.push(`- 候选数 ${policy.want}｜价格带 $${policy.priceMin}–$${policy.priceMax}｜评论 ≤${policy.reviewMax}`);
L.push(`- 重量 ≤${policy.maxWeightKg}kg｜MOQ ≤${policy.moqMax}｜毛利 ≥${policy.minMarginPct}%`);
L.push(`- 测试：${policy.testUnits} 件 / ${policy.testDays} 天 / 售罄率低于 ${policy.stopSellThroughPct}% 就停`);
L.push('', '## 按画像建议先看的探索方向（供给未验）', '');
for (const d of directions) L.push(`- **${d.direction}**：${d.why}｜词：${d.seedWords.join(' / ')}`);
const md = `${L.join('\n')}\n`;
if (args.out) {
  fs.mkdirSync(String(args.out).replace(/[\\/][^\\/]*$/, '') || '.', {recursive: true});
  fs.writeFileSync(String(args.out), md, 'utf8');
  console.log(`写入 ${args.out}`);
} else {
  console.log(md);
}
console.log(JSON.stringify({profile, policy, assumptions}, null, 1).slice(0, 4000));
