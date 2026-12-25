// evals/cases/frontier.mjs — 能力边界评估集（Frontier Tasks）
//
// 作用：记录"当前系统尚未完全自动化、但未来值得攻克"的边界场景。
// 这些用例单独计分，不阻塞发布闸门；每次架构或模型升级时重跑一遍，用来观察能力边界有没有前移。
import {plan} from '../../programs/route.mjs';
import {manualCostLines} from '../../programs/dive/flow.mjs';

/** @type {Array<{id:string, name:string, category:string, note:string, run:()=>Promise<{outcomeOk:boolean, trajectoryOk:boolean, details?:string[]}>}>} */
export const FRONTIER_CASES = Object.freeze([
  {
    id: 'fr-01-multi-platform-unified-chain',
    name: '单条链内同时跨 Amazon + TikTok 联合选品并自动汇总',
    category: 'multi-platform',
    note: '当前策略是单链单平台、第二平台单独跑一轮；未来可引入跨平台扇出子图',
    async run() {
      const p = plan('我亚马逊和 TikTok 都做，帮我一起选品对比', {});
      const platformsInSteps = new Set(p.steps.map((s) => s.args?.platform ?? p.profile.platform));
      const unified = platformsInSteps.has('amazon') && platformsInSteps.has('tiktok');
      return {
        outcomeOk: unified,
        trajectoryOk: unified,
        details: [
          unified
            ? '已支持单链跨平台'
            : `当前按主平台 ${p.profile.platform} 跑，其余单开：${(p.platforms?.others ?? []).join('、')}`,
        ],
      };
    },
  },
  {
    id: 'fr-02-temu-official-commission-auto-costing',
    name: 'Temu 平台佣金与履约费自动核算（不靠手工参数）',
    category: 'cross-platform-economics',
    note: '当前 Temu 佣金与全/半托管扣点未自动核实，按纪律留空不编造',
    async run() {
      const lines = manualCostLines({platform: 'temu', site: 'US', product: {price: 12.99}, overrides: {}});
      const hasFee = Boolean(lines.referral && lines.fulfillment);
      return {
        outcomeOk: hasFee,
        trajectoryOk: hasFee,
        details: [hasFee ? '已补齐 Temu 费率' : '当前诚实留空（缺 Temu 实测佣金/履约档）'],
      };
    },
  },
]);
