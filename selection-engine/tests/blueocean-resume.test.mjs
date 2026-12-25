// PR-A：离线续接（resumeRun）测试：只用落盘数据 + 复核文件，不调接口
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {resumeRun, writeResumeReport} from '../programs/blueocean/resume.mjs';

const tmp = () => fs.mkdtempSync(join(os.tmpdir(), 'dsh-resume-'));

function setup() {
  const dir = tmp();
  const reviewPath = join(dir, 'review.json');
  const confirmedPath = join(dir, 'confirmed.json');
  fs.writeFileSync(reviewPath, JSON.stringify({USD1: 'C', USD2: 'C'}), 'utf8');
  fs.writeFileSync(confirmedPath, JSON.stringify(['USD1', 'USD2']), 'utf8');
  const row = {
    asin: 'B0R1',
    title: 'leather kit',
    price: 32.99,
    market: 'Leathercraft Accessories',
    queueStatus: 'manual',
    patentImage: {level: 'high', allBlocking: [{no: 'USD1'}, {no: 'USD2'}]},
    patentWeakHits: 0,
    patentStrongPending: 0,
    patentNoHits: false,
    account: {level: 'ok', grossMarginPct: 45.4},
    evidenceStatus: 'partial',
  };
  fs.writeFileSync(join(dir, 'candidates.jsonl'), `${JSON.stringify(row)}\n`, 'utf8');
  return {dir, reviewPath, confirmedPath};
}

test('resumeRun：confirmed C + 商业通过 → ready，并写报告', () => {
  const {dir, reviewPath, confirmedPath} = setup();
  const r = resumeRun({runDir: dir, reviewPath, confirmedPath});
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].workflowStatus, 'ready');
  assert.equal(r.rows[0].patentStatus, 'cleared');
  assert.equal(r.ready.length, 1);
  const paths = writeResumeReport({runDir: dir, result: r});
  assert.ok(fs.existsSync(paths.jsonPath));
  assert.ok(fs.readFileSync(paths.mdPath, 'utf8').includes('离线续接'));
});

test('resumeRun：缺 confirmed 不降级；没有 candidates.jsonl 报错', () => {
  const {dir, reviewPath} = setup();
  const empty = join(dir, 'empty.json');
  fs.writeFileSync(empty, '[]', 'utf8');
  const r = resumeRun({runDir: dir, reviewPath, confirmedPath: empty});
  assert.equal(r.rows[0].workflowStatus, 'ip_review');
  assert.throws(() => resumeRun({runDir: join(dir, 'nope')}), /没有候选落盘/);
});
