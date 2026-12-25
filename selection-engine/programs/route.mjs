// route.mjs — 卖家一句话 → 跑哪些环节（2026-12-02）
//
// 设计见 docs/卖家入口与路由.md。三条纪律：
//   ① 不追问：最多输出 1–2 个"不问就没法分叉"的问题，其余用默认值；
//   ② 缺画像按情景给：画像用 seller-profile 的默认值 + 三档资金；
//   ③ 路由是"关键词匹配 + 显式规则"，不是黑箱猜测——匹配不到就走默认套餐，并在计划里写明"没听懂，按默认跑"。
//
// 用法：
//   node selection-engine/programs/route.mjs "帮我选品"
//   node selection-engine/programs/route.mjs "我的 listing 为什么没单" --id=B0XXXXXXXX --capital-cap=3000 --mode=精铺
//   node selection-engine/programs/route.mjs "要不要扩到 Temu" --id=B0XXXXXXXX --keyword="utensil holder"
//   node selection-engine/programs/route.mjs "随便看看" --platform=amazon

import {isMainModule} from '../platforms/core/is-main.mjs';
import {main} from './route-cli.mjs';

export * from './route-language.mjs';
export * from './route-graph.mjs';
export * from './route-plan.mjs';
export * from './route-render.mjs';
export * from './route-cli.mjs';

const isMain = isMainModule(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
