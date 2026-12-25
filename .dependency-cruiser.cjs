// 架构依赖约束（自定线，2026-12-15 加）。
// 只扫描生产代码，测试/fixtures 可以引用任何层；node_modules 不跟进去。
module.exports = {
  forbidden: [
    {
      name: 'runtime-is-leaf',
      comment: 'runtime 是底座，不应反向依赖程序、数据、判断或审计层',
      severity: 'error',
      from: {path: '^selection-engine/runtime/'},
      to: {path: '^selection-engine/(?!runtime/).+'},
    },
    {
      name: 'lower-layers-not-import-programs',
      comment: 'programs 是入口层，数据/判断/运行时不能反向依赖它',
      severity: 'error',
      from: {path: '^selection-engine/(platforms|economics|knowledge|analyzers|compliance|runtime|local|collect)/'},
      to: {path: '^selection-engine/programs/'},
    },
    {
      name: 'knowledge-not-upward',
      comment: '知识库可以引用 economics，但不能依赖程序、平台、审计或运行时',
      severity: 'error',
      from: {path: '^selection-engine/knowledge/'},
      to: {path: '^selection-engine/(programs|platforms|audit|runtime|analyzers|compliance|local|backtest|evals)/'},
    },
    {
      name: 'platforms-audit-only-rawlog',
      comment: '平台层只允许依赖审计层的原始留痕存储；其它审计工具都属于上层',
      severity: 'error',
      from: {path: '^selection-engine/platforms/'},
      to: {path: '^selection-engine/audit/', pathNot: '^selection-engine/audit/raw-log-store\\.mjs$'},
    },
    {
      name: 'no-static-circular',
      comment:
        '禁止静态循环依赖。现有 route↔run、mcp→fallback→cli→budget 是有意的懒加载闭环；只有整条环都含 dynamic-import 才放行，新增静态环会报错。',
      severity: 'error',
      from: {},
      to: {
        circular: true,
        viaOnly: {dependencyTypesNot: ['dynamic-import']},
      },
    },
  ],
  options: {
    doNotFollow: {path: 'node_modules'},
    exclude: {path: '(^|/)(tests|fixtures)/'},
  },
};
