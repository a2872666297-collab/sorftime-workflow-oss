// source-index.mjs — 用 TypeScript AST 建源码属性/字符串字面量索引，给消费规则与静态回退提供可核行号
import {existsSync, readFileSync} from 'node:fs';
import {join, relative, sep} from 'node:path';
import ts from 'typescript';
import {REPO_ROOT, walkFiles} from './sources.mjs';

const posix = (p) => String(p).replace(/\\/g, '/');

function listSourceFiles(root) {
  const spec = [
    [
      'blueocean',
      [join(root, 'selection-engine/programs/blueocean.mjs')],
      join(root, 'selection-engine/programs/blueocean'),
      (f) => f.endsWith('.mjs') && !/data-dictionary/.test(f),
    ],
    ['analyzers', [], join(root, 'selection-engine/analyzers'), (f) => f.endsWith('.mjs')],
    [
      'economics',
      [],
      join(root, 'selection-engine/economics'),
      (f) => f.endsWith('.mjs') && !f.includes(`${sep}fixtures${sep}`),
    ],
    ['local', [], join(root, 'selection-engine/local'), (f) => f.endsWith('.mjs')],
    [
      'compliance',
      [],
      join(root, 'selection-engine/compliance'),
      (f) => f.endsWith('.mjs') && !f.includes(`${sep}fixtures${sep}`),
    ],
    ['dive', [], join(root, 'selection-engine/programs/dive'), (f) => f.endsWith('.mjs')],
    [
      'amazon',
      [],
      join(root, 'selection-engine/platforms/amazon'),
      (f) => f.endsWith('.mjs') && !f.includes(`${sep}fixtures${sep}`),
    ],
    [
      'ali1688',
      [],
      join(root, 'selection-engine/platforms/ali1688'),
      (f) => f.endsWith('.mjs') && !f.includes(`${sep}fixtures${sep}`),
    ],
    ['select_adapters', [], join(root, 'selection-engine/programs/select/adapters'), (f) => f.endsWith('.mjs')],
  ];
  const out = [];
  for (const [area, singles, dir, filter] of spec) {
    for (const f of singles) if (existsSync(f)) out.push({file: f, area});
    for (const f of walkFiles(dir, filter)) out.push({file: f, area});
  }
  return out;
}

/** AST 抽属性名/字符串字面量（排除注释与变量噪声），返回 findEvidence(tokens,{areas,include,exclude,limit})。 */
export function buildSourceIndex({root = REPO_ROOT, maxPerToken = 12} = {}) {
  const files = listSourceFiles(root).map((x) => ({...x, rel: posix(relative(root, x.file))}));
  const index = new Map();
  const add = (token, entry) => {
    if (!token || typeof token !== 'string' || token.length < 2 || token.length > 80) return;
    const list = index.get(token) ?? [];
    if (list.length >= maxPerToken || list.some((x) => x.file === entry.file && x.line === entry.line)) return;
    list.push(entry);
    index.set(token, list);
  };
  for (const {rel, area, file} of files) {
    const text = readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node)) {
        add(node.name.text, {file: rel, area, line: lineOf(node.name), kind: 'prop'});
      } else if (
        ts.isElementAccessExpression(node) &&
        node.argumentExpression &&
        ts.isStringLiteralLike(node.argumentExpression)
      ) {
        add(node.argumentExpression.text, {file: rel, area, line: lineOf(node.argumentExpression), kind: 'prop'});
      } else if (
        ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node) ||
        ts.isMethodDeclaration(node)
      ) {
        const name = node.name;
        if (name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name))) {
          add(name.text, {file: rel, area, line: lineOf(name), kind: 'prop'});
        }
      } else if (ts.isBindingElement(node)) {
        const name = node.propertyName ?? node.name;
        if (name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name))) {
          add(name.text, {file: rel, area, line: lineOf(name), kind: 'prop'});
        }
      } else if (ts.isStringLiteralLike(node)) {
        add(node.text, {file: rel, area, line: lineOf(node), kind: 'string'});
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  const findEvidence = (tokens, {areas = null, include = null, exclude = null, limit = 6} = {}) => {
    const hits = [];
    for (const token of tokens ?? []) {
      for (const e of index.get(token) ?? []) {
        if (areas && !areas.includes(e.area)) continue;
        if (include && !include.test(e.file)) continue;
        if (exclude && exclude.test(e.file)) continue;
        if (hits.some((x) => x.file === e.file && x.line === e.line && x.token === token)) continue;
        hits.push({...e, token});
        if (hits.length >= limit) return hits;
      }
    }
    return hits;
  };
  return {
    files: files.length,
    byToken: index,
    hasToken: (token, opts = {}) => findEvidence([token], {...opts, limit: 1}).length > 0,
    findEvidence,
  };
}
