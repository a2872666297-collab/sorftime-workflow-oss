// correction-ledger.mjs — 纠错闭环台账的机器校验（0 积分，只读）。
// 2026-12-22 用户要求：每次纠错沉淀成“样例 + 回归测试 + 规则改动 + 复盘记录”，
// 同一类错误第二次出现必须让发布闸门失败。台账里每条都必须指向真实测试/评审；
// 同一错误类出现第二条就报错，逼着回到原条目的根因和防复发守卫，不许只加一行了事。
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateReviewRecord} from '../../scripts/ops/code-review-check.mjs';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const CORRECTION_LEDGER = 'selection-engine/audit/correction-ledger.json';
const FIELDS = ['id', 'date', 'class', 'title', 'rootCause', 'reproduction', 'correction', 'guard', 'review'];
const KNOWN_GUARDS = new Set(['contradictions', 'delivery', 'correction-loop']);

const isText = (v) => typeof v === 'string' && v.trim().length > 0;
const validDate = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

export function validateCorrectionLedger({root = REPO_ROOT, ledgerPath = null} = {}) {
  const file = ledgerPath ?? join(root, CORRECTION_LEDGER);
  const problems = [];
  let ledger;
  try {
    ledger = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return {ok: false, entries: 0, problems: [`纠错台账读不了或不是 JSON：${String(e?.message ?? e).slice(0, 120)}`]};
  }
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  if (!entries.length) problems.push('纠错台账至少要有 1 条已关闭的纠错');
  const ids = new Set();
  const classes = new Set();
  for (const [i, entry] of entries.entries()) {
    const where = `entry[${i}]${entry?.id ? `(${entry.id})` : ''}`;
    for (const field of FIELDS) if (!isText(entry?.[field])) problems.push(`${where} 缺字段：${field}`);
    if (isText(entry?.date) && !validDate(entry.date)) problems.push(`${where} date 不是真实日期：${entry.date}`);
    if (isText(entry?.id)) {
      if (ids.has(entry.id)) problems.push(`${where} id 重复：${entry.id}`);
      ids.add(entry.id);
    }
    if (isText(entry?.class)) {
      const classKey = String(entry.class).trim().toLowerCase().replace(/\s+/g, ' ');
      if (classes.has(classKey))
        problems.push(
          `${where} 同一类错误第二次出现（class=${entry.class}）：发布闸门红灯，先回到原条目补根因和防复发守卫`,
        );
      classes.add(classKey);
    }
    if (isText(entry?.guard) && !KNOWN_GUARDS.has(String(entry.guard).trim()))
      problems.push(`${where} guard 不是已知的发布闸门：${entry.guard}`);
    const tests = Array.isArray(entry?.regressionTests) ? entry.regressionTests : [];
    if (!tests.length) problems.push(`${where} 至少要有 1 条 regressionTests`);
    for (const rel of tests) {
      if (!isText(rel)) {
        problems.push(`${where} regressionTests 有空路径`);
        continue;
      }
      const testText = String(rel).replace(/\\/g, '/');
      if (!/^selection-engine\/tests\/[^/]+\.test\.mjs$/.test(testText))
        problems.push(`${where} regressionTests 只收 selection-engine/tests/*.test.mjs：${rel}`);
      const testPath = join(root, testText);
      if (!existsSync(testPath)) problems.push(`${where} 回归测试不存在：${rel}`);
      else if (!/\btest\s*\(/.test(readFileSync(testPath, 'utf8')))
        problems.push(`${where} 那个文件里没有 test(...) 用例：${rel}`);
    }
    if (isText(entry?.review)) {
      const reviewPath = join(root, entry.review);
      if (!existsSync(reviewPath)) problems.push(`${where} 复盘评审记录不存在：${entry.review}`);
      else {
        const checked = validateReviewRecord(reviewPath, {root, files: tests});
        if (!checked.ok)
          problems.push(`${where} 复盘评审记录不是这份改动的有效通过记录：${checked.problems.join('；')}`);
      }
    }
  }
  return {ok: problems.length === 0, entries: entries.length, problems};
}
