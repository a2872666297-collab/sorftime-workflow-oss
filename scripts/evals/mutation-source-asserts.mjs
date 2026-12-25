// @ts-check
// scripts/evals/mutation-source-asserts.mjs — 找出“源码断言”用例：读生产模块源码文本并拿文本做断言。
// Stryker 会改写被变异模块的源码（插入 stryMutAct/stryCov 包装），这类用例在 dry run 里会因字面量对不上误报失败；
// mutation-all 规划时把它们映射到对应目标，用 --test-skip-pattern 跳过这些用例（同文件里的行为测试继续跑）。
// 口径（启发式）：识别 test 函数体内经字面量/相对路径（含 new URL(rel, import.meta.url)）读取生产 .mjs 并断言的用例；
// 模块顶层读取、join 拼路径、目录遍历读取暂不识别（dry run 若仍失败会如实报 error）。蓝海家族读取（readBlueoceanSource* 等）
// 保守映射到全部 programs/blueocean 模块——只可能过度跳过，不会漏掉报错。

import * as acorn from 'acorn';
import {readFileSync, readdirSync} from 'node:fs';
import {join, relative, resolve, sep} from 'node:path';

const BO_READ_CALLS = new Set([
  'readBlueoceanSource',
  'readBlueoceanSourceSync',
  'readBlueoceanModuleFamily',
  'readBlueoceanModuleFamilySync',
  'readBlueoceanVerifierSource',
  'readBlueoceanVerifierSourceSync',
]);
const FILE_READ_CALLS = new Set(['readFileSync', 'readFile']);
const ASSERT_METHODS = new Set(['match', 'doesNotMatch', 'ok', 'strictEqual', 'deepEqual', 'equal']);
const TEXT_METHODS = new Set(['match', 'includes', 'test', 'startsWith', 'endsWith']);

/** @param {any} node @param {(n: any) => void} fn */
function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) walk(child, fn);
    } else if (value && typeof value === 'object' && typeof value.type === 'string') {
      walk(value, fn);
    }
  }
}

/** @param {any} node @returns {boolean} */
function isFunction(node) {
  return Boolean(
    node &&
    (node.type === 'ArrowFunctionExpression' ||
      node.type === 'FunctionExpression' ||
      node.type === 'FunctionDeclaration'),
  );
}

/**
 * @typedef {{testsDir: string, root: string, prod: Set<string>, boProd: Set<string>}} SourceAssertContext
 * @param {string} value
 * @param {SourceAssertContext} ctx
 * @returns {string | null}
 */
function resolveProdPath(value, ctx) {
  if (!value.endsWith('.mjs')) return null;
  let rel = value;
  if (rel.startsWith('../') || rel.startsWith('./')) {
    rel = relative(ctx.root, resolve(ctx.testsDir, rel)).split(sep).join('/');
  }
  return ctx.prod.has(rel) ? rel : null;
}

/**
 * @param {any} node
 * @param {SourceAssertContext} ctx
 * @returns {Set<string>}
 */
function prodPathsIn(node, ctx) {
  const out = new Set();
  walk(node, (n) => {
    if (n.type === 'Literal' && typeof n.value === 'string') {
      const rel = resolveProdPath(n.value, ctx);
      if (rel) out.add(rel);
    }
  });
  return out;
}

/** @param {string} name @param {Set<string>} helpers @returns {boolean} */
function isReadCallee(name, helpers) {
  return FILE_READ_CALLS.has(name) || BO_READ_CALLS.has(name) || helpers.has(name);
}

/**
 * 收集作用域里“会读取文件/源码”的函数名（只认 VariableDeclarator 的箭头/函数表达式）。
 * @param {any} scope
 * @param {Set<string>} helpers
 * @returns {Set<string>}
 */
function addReadHelpers(scope, helpers) {
  let changed = true;
  while (changed) {
    changed = false;
    walk(scope, (n) => {
      if (n.type !== 'VariableDeclarator' || n.id?.type !== 'Identifier' || !isFunction(n.init)) return;
      if (helpers.has(n.id.name)) return;
      let hit = false;
      walk(n.init.body, (m) => {
        if (m.type === 'CallExpression' && m.callee.type === 'Identifier' && isReadCallee(m.callee.name, helpers)) {
          hit = true;
        }
      });
      if (hit) {
        helpers.add(n.id.name);
        changed = true;
      }
    });
  }
  return helpers;
}

/**
 * @param {any} node
 * @param {SourceAssertContext} ctx
 * @param {Set<string>} helpers
 * @returns {Set<string>}
 */
function callPaths(node, ctx, helpers) {
  const paths = new Set();
  walk(node, (m) => {
    if (m.type !== 'CallExpression' || m.callee.type !== 'Identifier') return;
    const name = m.callee.name;
    if (BO_READ_CALLS.has(name)) for (const b of ctx.boProd) paths.add(b);
    if (!isReadCallee(name, helpers)) return;
    for (const p of prodPathsIn(m, ctx)) paths.add(p);
  });
  return paths;
}

/**
 * @param {any} fnBody
 * @param {SourceAssertContext} ctx
 * @param {Set<string>} helpers
 * @returns {Map<string, Set<string>>}
 */
function taintedPaths(fnBody, ctx, helpers) {
  /** @type {Map<string, Set<string>>} */
  const taint = new Map();
  let changed = true;
  while (changed) {
    changed = false;
    walk(fnBody, (m) => {
      if (m.type !== 'VariableDeclarator' || m.id?.type !== 'Identifier' || !m.init || isFunction(m.init)) return;
      const paths = callPaths(m.init, ctx, helpers);
      walk(m.init, (x) => {
        if (x.type === 'Identifier' && taint.has(x.name)) for (const p of taint.get(x.name)) paths.add(p);
      });
      if (!paths.size) return;
      const cur = taint.get(m.id.name) ?? new Set();
      const before = cur.size;
      for (const p of paths) cur.add(p);
      taint.set(m.id.name, cur);
      if (cur.size !== before) changed = true;
    });
  }
  return taint;
}

/**
 * @param {any} node
 * @param {Map<string, Set<string>>} taint
 * @param {SourceAssertContext} ctx
 * @param {Set<string>} helpers
 * @param {Set<string>} out
 */
function mergeSources(node, taint, ctx, helpers, out) {
  walk(node, (x) => {
    if (x.type === 'Identifier' && taint.has(x.name)) for (const p of taint.get(x.name)) out.add(p);
    if (x.type === 'CallExpression') for (const p of callPaths(x, ctx, helpers)) out.add(p);
  });
}

/**
 * @param {any} fnBody
 * @param {Map<string, Set<string>>} taint
 * @param {SourceAssertContext} ctx
 * @param {Set<string>} helpers
 * @returns {Set<string>}
 */
function assertedPaths(fnBody, taint, ctx, helpers) {
  const out = new Set();
  walk(fnBody, (m) => {
    if (m.type !== 'CallExpression') return;
    const callee = m.callee;
    const prop = callee.type === 'MemberExpression' && !callee.computed ? callee.property?.name : null;
    const objName =
      callee.type === 'MemberExpression' && callee.object?.type === 'Identifier' ? callee.object.name : null;
    if (objName === 'assert' && ASSERT_METHODS.has(prop)) {
      for (const arg of m.arguments) mergeSources(arg, taint, ctx, helpers, out);
    } else if (objName && taint.has(objName) && TEXT_METHODS.has(prop)) {
      for (const p of taint.get(objName)) out.add(p);
    }
  });
  return out;
}

/** @param {any} ast @returns {Array<{name: string, fn: any}>} */
function testCasesIn(ast) {
  /** @type {Array<{name: string, fn: any}>} */
  const cases = [];
  walk(ast, (n) => {
    if (n.type !== 'CallExpression' || n.callee.type !== 'Identifier' || n.callee.name !== 'test') return;
    if (n.arguments.length < 2 || n.arguments[0].type !== 'Literal' || typeof n.arguments[0].value !== 'string') return;
    const fn = n.arguments.find((a) => isFunction(a));
    if (fn) cases.push({name: n.arguments[0].value, fn});
  });
  return cases;
}

/**
 * @param {{root: string, prod: Iterable<string>}} opts
 * @returns {Array<{file: string, name: string, targets: string[]}>}
 */
export function findSourceAssertionCases({root, prod}) {
  const prodSet = new Set(prod);
  const boProd = new Set(
    [...prodSet].filter(
      (p) => p === 'selection-engine/programs/blueocean.mjs' || p.startsWith('selection-engine/programs/blueocean/'),
    ),
  );
  const testsDir = join(root, 'selection-engine', 'tests');
  const ctx = {testsDir, root, prod: prodSet, boProd};
  const out = [];
  for (const name of readdirSync(testsDir)) {
    if (!name.endsWith('.test.mjs')) continue;
    const source = readFileSync(join(testsDir, name), 'utf8');
    if (!source.includes('readFileSync') && !source.includes('readFile(') && !source.includes('_blueocean-source')) {
      continue;
    }
    let ast;
    try {
      ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
    } catch {
      continue;
    }
    const moduleHelpers = addReadHelpers(ast, new Set());
    for (const testCase of testCasesIn(ast)) {
      const helpers = addReadHelpers(testCase.fn.body, new Set(moduleHelpers));
      const taint = taintedPaths(testCase.fn.body, ctx, helpers);
      if (!taint.size) continue;
      const targets = assertedPaths(testCase.fn.body, taint, ctx, helpers);
      if (targets.size) {
        out.push({
          file: `selection-engine/tests/${name}`,
          name: testCase.name,
          targets: [...targets].sort(),
        });
      }
    }
  }
  return out;
}
