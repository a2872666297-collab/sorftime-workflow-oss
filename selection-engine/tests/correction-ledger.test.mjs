// correction-ledger.test.mjs — 2026-12-22 纠错台账校验：每条纠错必须有真实测试与复盘；同 class 第二次出现要红。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateCorrectionLedger, CORRECTION_LEDGER, REPO_ROOT} from '../audit/correction-ledger.mjs';

const ledgerText = readFileSync(join(REPO_ROOT, CORRECTION_LEDGER), 'utf8');

test('真实纠错台账有效：每条都指向存在的回归测试与通过的复盘记录', () => {
  const r = validateCorrectionLedger();
  assert.equal(r.ok, true, r.problems.join('；'));
  assert.ok(r.entries >= 2, '至少沉淀最近两次用户指出的问题');
});

test('同一类错误第二次出现：发布闸门直接红灯', () => {
  const ledge = JSON.parse(ledgerText);
  ledge.entries.push({...ledge.entries[0], id: 'second-time-same-class', class: '  MISSING-VALUE-COERCED-TO-ZERO  '});
  const dir = mkdtempSync(join(tmpdir(), 'correction-ledger-'));
  try {
    const file = join(dir, 'ledger.json');
    writeFileSync(file, JSON.stringify(ledge));
    const r = validateCorrectionLedger({ledgerPath: file});
    assert.equal(r.ok, false);
    assert.ok(
      r.problems.some((x) => /同一类错误第二次出现/.test(x)),
      JSON.stringify(r.problems),
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('台账里的回归测试和复盘记录必须真实存在，不能只写一句“已修”', () => {
  const ledge = JSON.parse(ledgerText);
  ledge.entries[0].regressionTests = ['selection-engine/tests/does-not-exist.test.mjs'];
  ledge.entries[0].review = 'docs/reviews/does-not-exist.md';
  const dir = mkdtempSync(join(tmpdir(), 'correction-ledger-'));
  try {
    const file = join(dir, 'ledger.json');
    writeFileSync(file, JSON.stringify(ledge));
    const r = validateCorrectionLedger({ledgerPath: file});
    assert.ok(
      r.problems.some((x) => /回归测试不存在/.test(x)),
      JSON.stringify(r.problems),
    );
    assert.ok(
      r.problems.some((x) => /复盘评审记录不存在/.test(x)),
      JSON.stringify(r.problems),
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('台账不能拿普通文件冒充回归测试，也不能借用无关但已通过的评审记录', () => {
  const badTest = JSON.parse(ledgerText);
  badTest.entries[0].regressionTests = ['package.json'];
  const wrongReview = JSON.parse(ledgerText);
  wrongReview.entries[0].review = wrongReview.entries[1].review;
  const unknownGuard = JSON.parse(ledgerText);
  unknownGuard.entries[0].guard = 'made-up-guard';
  const dir = mkdtempSync(join(tmpdir(), 'correction-ledger-'));
  try {
    const file = join(dir, 'ledger.json');
    writeFileSync(file, JSON.stringify(badTest));
    const a = validateCorrectionLedger({ledgerPath: file});
    assert.ok(
      a.problems.some((x) => /regressionTests 只收 selection-engine\/tests\/\*\.test\.mjs/.test(x)),
      JSON.stringify(a.problems),
    );
    writeFileSync(file, JSON.stringify(wrongReview));
    const b = validateCorrectionLedger({ledgerPath: file});
    assert.ok(
      b.problems.some((x) => /不是这份改动的有效通过记录/.test(x)),
      JSON.stringify(b.problems),
    );
    writeFileSync(file, JSON.stringify(unknownGuard));
    const c = validateCorrectionLedger({ledgerPath: file});
    assert.ok(
      c.problems.some((x) => /guard 不是已知的发布闸门/.test(x)),
      JSON.stringify(c.problems),
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
