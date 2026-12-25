// 拆分模块上下文守卫：F-008 拆分后个别模块把 mod 当 ctx 字段解构，实际 ctx 没提供，真跑才崩。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const dir = fileURLToPath(new URL('../programs/blueocean/', import.meta.url));

test('拆分模块用 mod() 时必须从 run-paths 导入，不能从 ctx 解构 mod', () => {
  const bad = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs'))) {
    const src = readFileSync(join(dir, f), 'utf8');
    if (!/\bmod\s*\(/.test(src)) continue;
    const importsMod = /import\s*\{[^}]*\bmod\b[^}]*\}\s*from\s*['"]\.\/run-paths\.mjs['"]/.test(src);
    const fromCtx = /const\s*\{[^}]*\bmod\b[^}]*\}\s*=\s*ctx\b/.test(src);
    if (!importsMod || fromCtx) bad.push(f);
  }
  assert.deepEqual(bad, []);
});
