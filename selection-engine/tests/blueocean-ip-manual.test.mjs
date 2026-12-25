import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ipManualOf} from '../programs/blueocean/ip-manual.mjs';

test('商标/版权：没有签收文件 → 待核，不算可做', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ip-manual-'));
  try {
    const r = ipManualOf('B0TEST', {dir});
    assert.equal(r.cleared, false);
    assert.deepEqual(r.missing, ['trademark', 'copyright']);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('商标/版权：两项都 true 才算签收', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ip-manual-'));
  try {
    writeFileSync(
      join(dir, 'B0OK.json'),
      JSON.stringify({trademark: true, copyright: true, by: '人', date: '2026-12-11'}),
    );
    writeFileSync(join(dir, 'B0HALF.json'), JSON.stringify({trademark: true, copyright: false}));
    assert.equal(ipManualOf('B0OK', {dir}).cleared, true);
    assert.equal(ipManualOf('B0HALF', {dir}).cleared, false);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
