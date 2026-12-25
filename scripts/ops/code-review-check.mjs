#!/usr/bin/env node
// scripts/ops/code-review-check.mjs
// 校验一份 Code Review 记录的字段、日期、身份、结论和声明的改动范围。
// 它只能校验“记录长什么样”，不能证明评审真的发生过，也不能判断评审质量——流程在 docs/代码评审.md。
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {basename, isAbsolute, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

// 模板里的十项必需字段。每项只能出现一次，避免“第一处写通过、后面又打回”被误判为通过。
const REQUIRED_FIELDS = [
  '评审日期',
  '作者',
  '评审人',
  '评审范围',
  '初评结论',
  '复评结论',
  '复核人',
  '复核日期',
  '验证证据',
  '评审结论',
];
const RECORD_NAME = /^(\d{4}-\d{2}-\d{2})-[^/]+\.md$/;
const NOT_APPLICABLE = '不适用';

/** 读出一份记录里某字段的所有出现值（`- 字段：值` 或 `字段: 值`）。 */
export function reviewFieldValues(text, field) {
  const escaped = String(field).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\s*(?:[-*]\\s*)?${escaped}\\s*[:：]\\s*(.*?)\\s*$`, 'gm');
  return [...String(text ?? '').matchAll(re)].map((m) => m[1].trim());
}

/** 读某字段的第一处值；找不到返回 null。严格校验请用 validateReviewRecord。 */
export function reviewField(text, field) {
  return reviewFieldValues(text, field)[0] ?? null;
}

/** 只解析 `评审范围` 字段，绝不拿整篇正文里提到过的文件名充数。 */
export function reviewScope(text) {
  const value = reviewField(text, '评审范围');
  if (!value) return [];
  return value
    .split(/[,，、;；]+/)
    .map((s) => s.trim().replace(/^`|`$/g, '').replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(Boolean);
}

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ''))) return false;
  const [y, m, d] = value.split('-').map(Number);
  return (
    m >= 1 &&
    m <= 12 &&
    d >= 1 &&
    d <= new Date(Date.UTC(y, m, 0)).getUTCDate() &&
    new Date(Date.UTC(y, m - 1, d)).getUTCFullYear() === y
  );
}

function normalizeIdentity(value) {
  return String(value ?? '')
    .replace(/[（(][^（）()]*[）)]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function collectReviewFields(text, problems) {
  const values = Object.fromEntries(REQUIRED_FIELDS.map((f) => [f, reviewFieldValues(text, f)]));
  for (const f of REQUIRED_FIELDS) {
    if (!values[f].length) problems.push(`缺字段：${f}`);
    else if (values[f].length > 1) problems.push(`字段只能出现一次：${f}（出现 ${values[f].length} 次）`);
    else if (!values[f][0]) problems.push(`字段不能为空：${f}`);
  }
  return values;
}

function checkReviewDates(problems, date, reDate, reDateNA) {
  if (date && !isCalendarDate(date)) problems.push(`评审日期不是真实日期（YYYY-MM-DD）：${date}`);
  if (reDate && !reDateNA && !isCalendarDate(reDate)) {
    problems.push(`复核日期不是真实日期（YYYY-MM-DD）：${reDate}`);
  }
  if (date && reDate && isCalendarDate(date) && !reDateNA && isCalendarDate(reDate) && reDate < date) {
    problems.push('复核日期不能早于评审日期');
  }
}

function checkReviewFilename(problems, abs, date) {
  const name = basename(abs);
  const nameMatch = name.match(RECORD_NAME);
  if (!nameMatch) problems.push(`文件名必须为 YYYY-MM-DD-<主题>.md：${name}`);
  else if (date && nameMatch[1] !== date) problems.push('文件名里的日期必须与评审日期一致');
}

function checkReviewIdentities(problems, author, reviewer, reReviewer, reReviewerNA) {
  if (author && reviewer && normalizeIdentity(author) === normalizeIdentity(reviewer)) {
    problems.push('评审人不能是作者本人');
  }
  if (author && reReviewer && !reReviewerNA && normalizeIdentity(author) === normalizeIdentity(reReviewer)) {
    problems.push('复核人不能是作者本人');
  }
  if (reviewer && !normalizeIdentity(reviewer)) problems.push('评审人无法识别');
  if (reReviewer && !reReviewerNA && !normalizeIdentity(reReviewer)) problems.push('复核人无法识别');
}

function checkReviewConclusions(problems, fields) {
  const {initial, reReview, reReviewNA, reReviewerNA, reDateNA, verdict, evidence} = fields;
  if (initial && initial !== '通过' && initial !== '打回修改') {
    problems.push(`初评结论只能写“通过”或“打回修改”：${initial}`);
  }
  if (reReview && reReview !== '通过' && !reReviewNA) {
    problems.push(`复评结论只能写“通过”或“不适用”：${reReview}`);
  }
  // 初评打回后必须有一次实际复评。初评直接通过时，允许写“不适用”，不能硬造一次不存在的复评。
  if (initial === '打回修改') {
    if (reReview !== '通过') problems.push('初评打回修改时，复评结论必须是“通过”');
    if (reReviewerNA) problems.push('初评打回修改时，复核人不能写“不适用”');
    if (reDateNA) problems.push('初评打回修改时，复核日期不能写“不适用”');
  } else if (initial === '通过') {
    if (reReview === NOT_APPLICABLE) {
      if (!reReviewerNA) problems.push('复评结论写“不适用”时，复核人必须写“不适用”');
      if (!reDateNA) problems.push('复评结论写“不适用”时，复核日期必须写“不适用”');
    } else if (reReview === '通过') {
      if (reReviewerNA) problems.push('复评结论写“通过”时，复核人不能写“不适用”');
      if (reDateNA) problems.push('复评结论写“通过”时，复核日期不能写“不适用”');
    }
  }
  if (verdict !== null && verdict !== '通过') problems.push(`最终评审结论必须是“通过”：${verdict}`);
  if (evidence !== null && !evidence) problems.push('验证证据不能为空');
}

function checkReviewFiles(problems, files, scope, requireFiles) {
  const normalizedFiles = files
    .map((f) =>
      String(f ?? '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\.\//, ''),
    )
    .filter(Boolean);
  if (requireFiles && !normalizedFiles.length) problems.push('至少提供一个 --files=<改动文件，逗号分隔>');
  for (const f of normalizedFiles) {
    if (!scope.includes(f)) problems.push(`评审范围没有点名改动的文件：${f}`);
  }
}

/**
 * 校验一份评审记录。只查结构和字段，不假装能判断评审质量。
 * @param {string} filePath 相对仓库根或绝对路径
 * @param {{root?:string, files?:string[], requireFiles?:boolean}} [options]
 * @returns {{ok:boolean, file:string|null, reviewer:string|null, verdict:string|null, problems:string[]}}
 */
export function validateReviewRecord(filePath, {root = REPO_ROOT, files = [], requireFiles = true} = {}) {
  const problems = [];
  const raw = String(filePath ?? '').trim();
  if (!raw) {
    return {ok: false, file: null, reviewer: null, verdict: null, problems: ['缺少 --record=<评审记录.md>']};
  }
  const abs = isAbsolute(raw) ? raw : resolve(root, raw);
  const rel = relative(root, abs).replace(/\\/g, '/');
  if (!rel.startsWith('docs/reviews/') || rel.startsWith('../')) {
    problems.push('评审记录必须放在 docs/reviews/ 下');
  }
  if (rel.endsWith('/_TEMPLATE.md')) problems.push('模板本身不是评审记录');
  if (!existsSync(abs)) {
    problems.push(`评审记录不存在：${rel}`);
    return {ok: false, file: rel, reviewer: null, verdict: null, problems};
  }

  const text = readFileSync(abs, 'utf8');
  const values = collectReviewFields(text, problems);

  const one = (f) => (values[f].length === 1 ? values[f][0] : null);
  const date = one('评审日期');
  const author = one('作者');
  const reviewer = one('评审人');
  const scope = values['评审范围'].length === 1 ? reviewScope(text) : [];
  const initial = one('初评结论');
  const reReview = one('复评结论');
  const reReviewer = one('复核人');
  const reDate = one('复核日期');
  const evidence = one('验证证据');
  const verdict = one('评审结论');
  const reReviewNA = reReview === NOT_APPLICABLE;
  const reReviewerNA = reReviewer === NOT_APPLICABLE;
  const reDateNA = reDate === NOT_APPLICABLE;

  checkReviewDates(problems, date, reDate, reDateNA);
  checkReviewFilename(problems, abs, date);
  checkReviewIdentities(problems, author, reviewer, reReviewer, reReviewerNA);
  checkReviewConclusions(problems, {initial, reReview, reReviewNA, reReviewerNA, reDateNA, verdict, evidence});
  checkReviewFiles(problems, files, scope, requireFiles);

  return {
    ok: problems.length === 0,
    file: rel,
    reviewer: reviewer ?? null,
    verdict: verdict ?? null,
    problems,
  };
}

/** 列出 docs/reviews 下按“YYYY-MM-DD-主题.md”命名的评审记录。 */
export function listReviewRecords({root = REPO_ROOT} = {}) {
  const dir = resolve(root, 'docs/reviews');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => RECORD_NAME.test(f))
    .sort()
    .map((f) => `docs/reviews/${f}`);
}

/**
 * 整个 Code Review 流程资产是否还在位：政策、模板、PR 模板，以及每份存档记录都合格。
 * 这是资产存在性检查，不等于每一笔改动都评过。新打回的记录不能被一份旧通过记录盖过去。
 */
export function checkReviewProcess({root = REPO_ROOT} = {}) {
  const missing = [];
  const need = ['docs/代码评审.md', 'docs/reviews/_TEMPLATE.md', 'docs/reviews/README.md'];
  for (const f of need) if (!existsSync(resolve(root, f))) missing.push(`缺文件：${f}`);
  const pr = resolve(root, '.github/pull_request_template.md');
  if (!existsSync(pr)) missing.push('缺文件：.github/pull_request_template.md');
  else if (!/Code Review/i.test(readFileSync(pr, 'utf8'))) missing.push('PR 模板里没有 Code Review 段');

  const records = listReviewRecords({root});
  const valid = [];
  for (const record of records) {
    const res = validateReviewRecord(record, {root, requireFiles: false});
    if (res.ok) valid.push(record);
    else missing.push(`${record} 不合格：${res.problems.join('；')}`);
  }
  if (!records.length) missing.push('docs/reviews 下没有一份通过校验的评审记录');
  else if (!valid.length) missing.push('docs/reviews 下没有一份通过校验的评审记录');

  return {ok: missing.length === 0, missing, records: records.length, validRecords: valid.length};
}

function cli() {
  const args = process.argv.slice(2);
  const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const record = opt('record');
  const files = String(opt('files') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!record || !files.length) {
    console.error('用法：node scripts/ops/code-review-check.mjs --record=docs/reviews/<记录>.md --files=文件1,文件2');
    process.exit(2);
  }
  const res = validateReviewRecord(record, {files});
  if (!res.ok) {
    console.error('Code Review 记录不合格：');
    for (const p of res.problems) console.error(`- ${p}`);
    process.exit(1);
  }
  console.log(`Code Review 记录有效：${res.file}｜评审人：${res.reviewer}｜结论：${res.verdict}`);
}

if (resolve(process.argv[1] ?? '') === resolve(fileURLToPath(import.meta.url))) cli();
