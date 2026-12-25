// tests/code-review-check.test.mjs — Code Review 固定流程的机器可校验部分（离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tempDir} from './_tmpdir.mjs';
import {
  checkReviewProcess,
  reviewField,
  reviewFieldValues,
  validateReviewRecord,
  REPO_ROOT,
} from '../../scripts/ops/code-review-check.mjs';

const GOOD = [
  '# Code Review：测试',
  '',
  '- 评审日期：2026-12-17',
  '- 作者：alice',
  '- 评审人：bob',
  '- 评审范围：selection-engine/a.mjs, selection-engine/b.mjs',
  '- 初评结论：打回修改',
  '- 复评结论：通过',
  '- 复核人：bob',
  '- 复核日期：2026-12-17',
  '- 验证证据：npm run gate 全通过，全量离线单测 0 失败',
  '- 评审结论：通过',
].join('\n');
const FIRST_PASS = GOOD.replace('- 初评结论：打回修改', '- 初评结论：通过')
  .replace('- 复评结论：通过', '- 复评结论：不适用')
  .replace('- 复核人：bob', '- 复核人：不适用')
  .replace('- 复核日期：2026-12-17', '- 复核日期：不适用');
const FILES = ['selection-engine/a.mjs', 'selection-engine/b.mjs'];

function writeTemp(root, name, body) {
  mkdirSync(join(root, 'docs/reviews'), {recursive: true});
  const path = join(root, 'docs/reviews', name);
  writeFileSync(path, body);
  return path;
}

function processRoot() {
  const root = tempDir('review-process-');
  writeTemp(root, '_TEMPLATE.md', '# Template');
  writeTemp(root, 'README.md', '# Reviews');
  writeTemp(root, '2026-12-17-good.md', GOOD);
  writeFileSync(join(root, 'docs/代码评审.md'), '# Code Review');
  mkdirSync(join(root, '.github'), {recursive: true});
  writeFileSync(join(root, '.github/pull_request_template.md'), '## Code Review\n');
  return root;
}

test('Code Review 记录：十项字段齐、评审人不是作者、范围覆盖改动文件才算过关', () => {
  const root = tempDir('review-check-');
  const path = writeTemp(root, '2026-12-17-good.md', GOOD);
  const ok = validateReviewRecord(path, {root, files: FILES});
  assert.equal(ok.ok, true, JSON.stringify(ok.problems));
  assert.equal(ok.reviewer, 'bob');
  assert.equal(ok.verdict, '通过');
  assert.equal(reviewField(GOOD, '评审结论'), '通过');
  assert.equal(reviewFieldValues(GOOD, '评审结论').length, 1);
  const missing = validateReviewRecord(path, {root, files: ['selection-engine/a.mjs', 'selection-engine/c.mjs']});
  assert.equal(missing.ok, false);
  assert.ok(missing.problems.some((p) => p.includes('selection-engine/c.mjs')));
  const noFiles = validateReviewRecord(path, {root});
  assert.equal(noFiles.ok, false);
  assert.ok(noFiles.problems.some((p) => p.includes('至少提供一个 --files')));
});

test('Code Review 记录：缺字段、自己评自己、打回结论、模板都不能算通过', () => {
  const root = tempDir('review-check-');
  const cases = [
    [GOOD.replace('- 评审人：bob\n', ''), /缺字段：评审人/],
    [GOOD.replace('- 评审人：bob', '- 评审人：alice'), /评审人不能是作者本人/],
    [GOOD.replace('- 评审人：bob', '- 评审人：alice（独立上下文）'), /评审人不能是作者本人/],
    [GOOD.replace('- 复核人：bob', '- 复核人：alice（复核）'), /复核人不能是作者本人/],
    [GOOD.replace('- 评审结论：通过', '- 评审结论：打回修改'), /最终评审结论必须是“通过”/],
    [GOOD.replace('- 评审日期：2026-12-17', '- 评审日期：2026/12/17'), /真实日期/],
    [GOOD.replace('- 评审日期：2026-12-17', '- 评审日期：2026-02-31'), /真实日期/],
    [GOOD.replace('- 复核日期：2026-12-17', '- 复核日期：2026-12-16'), /复核日期不能早于评审日期/],
  ];
  cases.forEach(([body, re], i) => {
    const res = validateReviewRecord(writeTemp(root, `2026-12-17-bad-${i}.md`, body), {root, files: FILES});
    assert.equal(res.ok, false, `案例 ${i}`);
    assert.ok(
      res.problems.some((p) => re.test(p)),
      `${i}: ${JSON.stringify(res.problems)}`,
    );
  });
  const tpl = writeTemp(root, '_TEMPLATE.md', GOOD);
  const r = validateReviewRecord(tpl, {root, files: FILES});
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes('模板')));
  const outside = validateReviewRecord(join(root, 'README.md'), {root, files: FILES});
  assert.equal(outside.ok, false);
});

test('Code Review 记录：重复字段、含糊结论、日期或文件名不一致都拒绝', () => {
  const root = tempDir('review-check-');
  const cases = [
    [`${GOOD}\n- 评审结论：打回修改\n`, '2026-12-17-dup-verdict.md', /字段只能出现一次：评审结论/],
    [
      GOOD.replace('- 评审结论：通过', '- 评审结论：通过（阻断项 1 个未关闭）'),
      '2026-12-17-hedge.md',
      /最终评审结论必须是“通过”/,
    ],
    [GOOD.replace('- 评审日期：2026-12-17', '- 评审日期：2026-13-99'), '2026-12-17-bad-calendar.md', /真实日期/],
    [GOOD, '2026-12-18-date-mismatch.md', /文件名里的日期/],
    [GOOD, 'note.md', /文件名必须为/],
  ];
  cases.forEach(([body, name, re], i) => {
    const res = validateReviewRecord(writeTemp(root, name, body), {root, files: FILES});
    assert.equal(res.ok, false, `案例 ${i}`);
    assert.ok(
      res.problems.some((p) => re.test(p)),
      `${i}: ${JSON.stringify(res.problems)}`,
    );
  });
  const conflictingReviewer = validateReviewRecord(
    writeTemp(root, '2026-12-17-dup-reviewer.md', `${GOOD}\n- 评审人：carol\n`),
    {root, files: FILES},
  );
  assert.equal(conflictingReviewer.ok, false);
  assert.ok(conflictingReviewer.problems.some((p) => p.includes('评审人')));
});

test('初评直接通过时不用硬造复评：三项写“不适用”或记录一次真实复核都可以，但不能写一半', () => {
  const root = tempDir('review-check-');
  const ok = validateReviewRecord(writeTemp(root, '2026-12-17-first-pass.md', FIRST_PASS), {root, files: FILES});
  assert.equal(ok.ok, true, JSON.stringify(ok.problems));

  const confirmed = GOOD.replace('- 初评结论：打回修改', '- 初评结论：通过');
  const withConfirmation = validateReviewRecord(writeTemp(root, '2026-12-17-first-pass-confirmed.md', confirmed), {
    root,
    files: FILES,
  });
  assert.equal(withConfirmation.ok, true, JSON.stringify(withConfirmation.problems));

  const halfNA = FIRST_PASS.replace('- 复核日期：不适用', '- 复核日期：2026-12-17');
  const half = validateReviewRecord(writeTemp(root, '2026-12-17-half-na.md', halfNA), {root, files: FILES});
  assert.equal(half.ok, false);
  assert.ok(half.problems.some((p) => p.includes('复核日期必须写“不适用”')));

  const unconfirmed = FIRST_PASS.replace('- 复评结论：不适用', '- 复评结论：通过');
  const missingConfirmation = validateReviewRecord(writeTemp(root, '2026-12-17-missing-confirmation.md', unconfirmed), {
    root,
    files: FILES,
  });
  assert.equal(missingConfirmation.ok, false);
  assert.ok(missingConfirmation.problems.some((p) => p.includes('复核人不能写“不适用”')));

  const missingRecheckDate = FIRST_PASS.replace('- 复评结论：不适用', '- 复评结论：通过').replace(
    '- 复核人：不适用',
    '- 复核人：bob',
  );
  const noRecheckDate = validateReviewRecord(
    writeTemp(root, '2026-12-17-missing-recheck-date.md', missingRecheckDate),
    {root, files: FILES},
  );
  assert.equal(noRecheckDate.ok, false);
  assert.ok(noRecheckDate.problems.some((p) => p.includes('复核日期不能写“不适用”')));

  const rejected = GOOD.replace('- 复评结论：通过', '- 复评结论：不适用')
    .replace('- 复核人：bob', '- 复核人：不适用')
    .replace('- 复核日期：2026-12-17', '- 复核日期：不适用');
  const closedWithoutReview = validateReviewRecord(
    writeTemp(root, '2026-12-17-rejected-without-recheck.md', rejected),
    {root, files: FILES},
  );
  assert.equal(closedWithoutReview.ok, false);
  assert.ok(closedWithoutReview.problems.some((p) => p.includes('初评打回修改时，复评结论必须是“通过”')));
});

test('Code Review 记录：评审范围只认“评审范围”字段，正文提到不算被评过', () => {
  const root = tempDir('review-check-');
  const body = `${GOOD}\n\n正文里提到 selection-engine/c.mjs，不代表它在评审范围里。\n`;
  const res = validateReviewRecord(writeTemp(root, '2026-12-17-scope.md', body), {
    root,
    files: ['selection-engine/a.mjs', 'selection-engine/c.mjs'],
  });
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes('selection-engine/c.mjs')));
});

test('固定流程资产在位；新打回的记录不能被旧通过记录盖过去', () => {
  const root = processRoot();
  const before = checkReviewProcess({root});
  assert.equal(before.ok, true, JSON.stringify(before.missing));
  assert.equal(before.validRecords, 1);
  writeTemp(root, '2026-12-18-rejected.md', GOOD.replace('- 评审结论：通过', '- 评审结论：打回修改'));
  const after = checkReviewProcess({root});
  assert.equal(after.ok, false);
  assert.ok(after.missing.some((p) => p.includes('2026-12-18-rejected.md')));
  assert.equal(after.validRecords, 1);

  const p = checkReviewProcess({root: REPO_ROOT});
  assert.equal(p.ok, true, JSON.stringify(p.missing));
  const r = validateReviewRecord('docs/reviews/2026-12-17-blueocean-hard-gate-fix.md', {
    files: ['selection-engine/programs/blueocean.mjs'],
  });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.equal(r.verdict, '通过');
});
