// module-health.mjs — 模块健康门禁：替代「生产文件 ≤400 行」这条失真代理指标。
// 真正拦住坏结构的三件事：
//   ① 机械拆分：禁止 *.part-NN.mjs（按行数硬切会把内聚模块切成互相 import 的碎片）；
//   ② 函数分支复杂度：每个函数按控制流分支计数（if/for/while/case/catch/?: + 1，不计 &&/||/?? 短路链），
//      新函数不得超过 BRANCH_COMPLEXITY_LIMIT；存量超线函数登记在基线里只降不涨；
//   ③ 模块规模上限：只作防失控的粗线上限（MODULE_LINE_CEILING），不再拿它当复杂度代理。
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import {parse} from 'acorn';

export const BRANCH_COMPLEXITY_LIMIT = 30;
export const MODULE_LINE_CEILING = 1800;
export const MODULE_HEALTH_BASELINE = 'selection-engine/audit/module-health-baseline.json';
export const MODULE_HEALTH_SCAN_DIRS = ['selection-engine', 'scripts'];
const DECISION_NODES = new Set([
  'IfStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'SwitchCase',
  'CatchClause',
  'ConditionalExpression',
]);
const isFunctionNode = (n) =>
  n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';

function functionName(node, parent) {
  if (node.id?.name) return node.id.name;
  if (parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier') return parent.id.name;
  if (parent?.type === 'Property' || parent?.type === 'MethodDefinition') {
    const key = parent.key;
    if (key?.type === 'Identifier') return key.name;
    if (key?.type === 'Literal') return String(key.value);
  }
  if (parent?.type === 'AssignmentExpression' && parent.left?.type === 'Identifier') return parent.left.name;
  if (parent?.type === 'AssignmentExpression' && parent.left?.type === 'MemberExpression') {
    const p = parent.left.property;
    if (p?.type === 'Identifier') return p.name;
  }
  return '(anonymous)';
}

function measureFunction(fn) {
  let complexity = 1;
  let maxDepth = 0;
  const visit = (node, level) => {
    if (!node || typeof node.type !== 'string') return;
    if (isFunctionNode(node)) return;
    let branching = DECISION_NODES.has(node.type);
    if (node.type === 'SwitchCase' && !node.test) branching = false;
    if (branching) complexity += 1;
    const entersBlock = branching && node.type !== 'ConditionalExpression' && node.type !== 'SwitchCase';
    const nextLevel = entersBlock ? level + 1 : level;
    if (entersBlock && nextLevel > maxDepth) maxDepth = nextLevel;
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue;
      const value = node[key];
      if (Array.isArray(value)) for (const child of value) visit(child, nextLevel);
      else if (value && typeof value.type === 'string') visit(value, nextLevel);
    }
  };
  for (const key of Object.keys(fn)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'id') continue;
    const value = fn[key];
    if (Array.isArray(value)) for (const child of value) visit(child, 0);
    else if (value && typeof value.type === 'string') visit(value, 0);
  }
  return {complexity, maxDepth};
}

/** 解析一个模块，返回函数级分支复杂度（同文件重名时追加 #2）。 */
export function analyzeModule(code, file = '<module>') {
  const ast = parse(code, {ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true});
  const functions = [];
  const visit = (node, parent) => {
    if (!node || typeof node.type !== 'string') return;
    if (isFunctionNode(node)) {
      const {complexity, maxDepth} = measureFunction(node);
      functions.push({
        name: functionName(node, parent),
        line: node.loc.start.line,
        complexity,
        maxDepth,
        lines: node.loc.end.line - node.loc.start.line + 1,
      });
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue;
      const value = node[key];
      if (Array.isArray(value)) for (const child of value) visit(child, node);
      else if (value && typeof value.type === 'string') visit(value, node);
    }
  };
  for (const n of ast.body) visit(n, null);
  const seen = new Map();
  for (const fn of functions) {
    const count = (seen.get(fn.name) ?? 0) + 1;
    seen.set(fn.name, count);
    fn.keyName = count === 1 ? fn.name : fn.name + '#' + count;
  }
  return {file, functions};
}

function listProductionFiles(root) {
  const out = [];
  for (const dir of MODULE_HEALTH_SCAN_DIRS) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    const stack = [abs];
    while (stack.length) {
      const cur = stack.pop();
      for (const ent of readdirSync(cur)) {
        const full = join(cur, ent);
        const st = statSync(full);
        if (st.isDirectory()) stack.push(full);
        else if (ent.endsWith('.mjs')) out.push(full);
      }
    }
  }
  return out.sort();
}

/** 生成当前仓库的复杂度基线对象（只列超过 limit 的函数）。更新基线前应先确认没有调高任何项。 */
export function buildModuleHealthBaseline({root = process.cwd(), limit = BRANCH_COMPLEXITY_LIMIT} = {}) {
  const functions = {};
  for (const abs of listProductionFiles(root)) {
    const rel = relative(root, abs).replace(/\\/g, '/');
    if (rel.includes('/tests/') || rel.includes('/fixtures/') || /\.part-\d+\.mjs$/.test(rel)) continue;
    const code = readFileSync(abs, 'utf8');
    for (const fn of analyzeModule(code, rel).functions) {
      if (fn.complexity > limit) functions[rel + '::' + fn.keyName] = fn.complexity;
    }
  }
  const sorted = Object.fromEntries(Object.entries(functions).sort(([a], [b]) => a.localeCompare(b)));
  return {schema: 'module-health-baseline-v1', metric: 'branch-complexity', limit, functions: sorted};
}

export function scanModuleHealth({
  root = process.cwd(),
  limit = BRANCH_COMPLEXITY_LIMIT,
  ceiling = MODULE_LINE_CEILING,
  baseline = null,
} = {}) {
  let base = baseline;
  if (base == null) {
    const bf = join(root, MODULE_HEALTH_BASELINE);
    base = existsSync(bf) ? (JSON.parse(readFileSync(bf, 'utf8')).functions ?? {}) : {};
  }
  const findings = [];
  let checked = 0;
  let fnCount = 0;
  let baselined = 0;
  for (const abs of listProductionFiles(root)) {
    const rel = relative(root, abs).replace(/\\/g, '/');
    if (rel.includes('/tests/') || rel.includes('/fixtures/')) continue;
    checked += 1;
    if (/\.part-\d+\.mjs$/.test(rel)) {
      findings.push({rule: 'mechanical-split', file: rel, line: 1, detail: '禁止按行数机械拆分的 .part-NN.mjs 文件'});
    }
    const code = readFileSync(abs, 'utf8');
    const lines = code.split(/\r?\n/).length;
    if (lines > ceiling) {
      findings.push({rule: 'module-size-limit', file: rel, line: 1, detail: `${lines} 行 > 模块上限 ${ceiling} 行`});
    }
    let fx;
    try {
      fx = analyzeModule(code, rel);
    } catch (e) {
      findings.push({rule: 'parse-error', file: rel, line: 1, detail: e.message});
      continue;
    }
    for (const fn of fx.functions) {
      fnCount += 1;
      const key = rel + '::' + fn.keyName;
      const cap = base[key];
      if (cap != null) {
        baselined += 1;
        if (fn.complexity > cap) {
          findings.push({
            rule: 'branch-complexity-ratchet',
            file: rel,
            line: fn.line,
            detail: `${fn.name} 分支复杂度 ${fn.complexity} > 基线 ${cap}（存量只许降不许涨）`,
          });
        }
      } else if (fn.complexity > limit) {
        findings.push({
          rule: 'branch-complexity-limit',
          file: rel,
          line: fn.line,
          detail: `${fn.name} 分支复杂度 ${fn.complexity} > 上限 ${limit}`,
        });
      }
    }
  }
  return {findings, checked, functions: fnCount, baselined, baselineTotal: Object.keys(base).length};
}
