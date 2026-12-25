// ESLint 安全配置（静态安全分析）：eslint-plugin-security 的全部 15 条规则都开。
// 分档（自定线，2026-12-14 定）：
//   高危 = 代码本身就有问题、不依赖部署形态（注入、越界、弱随机、XSS/CSRF 开关、源码级隐藏字符）→ error，阻断；
//   中低危 = 取决于调用参数或部署形态（动态文件名、动态正则、起子进程、对象下标、计时侧信道…）→ warn，只报告。
// detect-unsafe-regex 放在中低危：它底下的 safe-regex 是启发式，只要"重复里套重复"（如 \d+(?:\.\d+)?）就报，
// 2026-12-14 全库 57 处命中逐条看过都是这种形态；用精确分析器（recheck）复核，没有一处是指数级回溯。
import security from 'eslint-plugin-security';
import tseslint from 'typescript-eslint';
import globals from 'globals';

const ignores = ['node_modules/**', 'out/**', 'demo_raw/**', '.tools/**', '.worktrees/**', 'archive/**'];

export default [
  {ignores},
  ...tseslint.config({
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [tseslint.configs.base],
    languageOptions: {globals: {...globals.node}},
  }),
  security.configs.recommended,
  {
    rules: {
      'security/detect-eval-with-expression': 'error',
      'security/detect-buffer-noassert': 'error',
      'security/detect-pseudoRandomBytes': 'error',
      'security/detect-disable-mustache-escape': 'error',
      'security/detect-no-csrf-before-method-override': 'error',
      'security/detect-bidi-characters': 'error',
      'security/detect-invisible-characters': 'error',
    },
  },
];
