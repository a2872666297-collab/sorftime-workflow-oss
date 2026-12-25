// ESLint 扁平配置（代码质量，常规规则集）。
// 排版交给 Prettier（.prettierrc.json），这里不管格式；安全规则单独在 eslint.security.config.mjs。
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

const nodeGlobals = {...globals.node};

// 不纳入检查的目录（两套配置共用）：
// - archive/：历史运行产物归档，archive/README.md 写明"原样保留"；项目自己的发布闸门
//   （selection-engine/programs/gate.mjs 的 walkFiles）也不扫它，这里保持一致。
// - .tools/：本地工具目录（gitleaks 便携版等），已在 .gitignore。
// - .worktrees/：本地 git worktree 目录（并行任务的工作副本），已在 .gitignore。
const ignores = ['node_modules/**', 'out/**', 'demo_raw/**', '.tools/**', '.worktrees/**', 'archive/**'];

export default [
  // 只含 ignores 的对象才是全局忽略；带别的键就只对那一条配置生效。
  {ignores},
  {linterOptions: {reportUnusedDisableDirectives: 'error'}},
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,jsx}'],
    languageOptions: {ecmaVersion: 'latest', globals: nodeGlobals},
    rules: {
      eqeqeq: ['error', 'always', {null: 'ignore'}],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-throw-literal': 'error',
      'no-return-await': 'error',
      'prefer-promise-reject-errors': 'error',
      'no-unneeded-ternary': 'error',
      'no-useless-return': 'error',
      'dot-notation': 'error',
      'object-shorthand': 'error',
      'no-shadow': 'error',
    },
  },
  ...tseslint.config({
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [...tseslint.configs.recommended],
    languageOptions: {globals: nodeGlobals},
  }),
  prettier,
];
