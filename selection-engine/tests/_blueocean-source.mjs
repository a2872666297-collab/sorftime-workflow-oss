// _blueocean-source.mjs — 读取蓝海模块家族的源码文本（入口 + programs/blueocean/ 下全部子模块）
// F-008 全量拆分后，静态源码断言检查的是整个模块家族，不再要求某一行必须落在入口文件里。
import {readFileSync, readdirSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const entry = fileURLToPath(new URL('../programs/blueocean.mjs', import.meta.url));
const dir = fileURLToPath(new URL('../programs/blueocean/', import.meta.url));

function walk(name, out = []) {
  for (const e of readdirSync(join(dir, name), {withFileTypes: true})) {
    const rel = name ? join(name, e.name) : e.name;
    if (e.isDirectory()) walk(rel, out);
    else if (e.name.endsWith('.mjs')) out.push(join(dir, rel));
  }
  return out;
}

export function readBlueoceanSourceSync() {
  return [entry, ...walk('').sort()].map((f) => readFileSync(f, 'utf8')).join('\n');
}

export async function readBlueoceanSource() {
  return readBlueoceanSourceSync();
}

export function readBlueoceanVerifierSourceSync() {
  return readFileSync(fileURLToPath(new URL('../programs/blueocean/verify-candidate.mjs', import.meta.url)), 'utf8');
}

/** 读 blueocean/ 下某个被拆分的模块入口 + 它的 *.part-*.mjs 兄弟文件 */
export function readBlueoceanModuleFamilySync(moduleFile) {
  const abs = fileURLToPath(new URL('../programs/blueocean/' + moduleFile, import.meta.url));
  const moduleDir = dirname(abs);
  const base = basename(abs, '.mjs');
  const parts = readdirSync(moduleDir)
    .filter((n) => n.startsWith(base + '.part-') && n.endsWith('.mjs'))
    .sort();
  return [base + '.mjs', ...parts].map((n) => readFileSync(join(moduleDir, n), 'utf8')).join('\n');
}

export async function readBlueoceanModuleFamily(moduleFile) {
  return readBlueoceanModuleFamilySync(moduleFile);
}
