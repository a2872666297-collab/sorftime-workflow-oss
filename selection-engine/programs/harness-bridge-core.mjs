// harness-bridge-core.mjs — AI harness（WorkBuddy 等）伴跑辅助：列出/读取待作答云端文件桥任务
//
// 设计边界（2026-12-24）：
//   · 纯本地文件读写与官方重算函数，不调任何 Sorftime 接口、不花积分、不联网；
//   · 看图的最终结论只能由 AI 真实看图后写 .result.json 提供；本工具绝不把 unknown/低置信 C 当成已排除；
//   · 看图回填输出到新子目录（默认 <runDir>/bridge-finalized），不改原轮报告、不改全局 patent-review 账本；
//   · stem 严格校验字符白名单，防路径穿越。

import fs from 'node:fs';
import path from 'node:path';

const SAFE_STEM = /^[A-Za-z0-9._-]{1,200}$/;

export function defaultCloudRoot(env = process.env) {
  return env?.SORFTIME_CLOUD_TASK_DIR || path.join('out', 'cloud-tasks');
}

function candidateDirs(cloudRoot, maxDays = 4) {
  const out = [cloudRoot];
  let subs = [];
  try {
    subs = fs
      .readdirSync(cloudRoot, {withFileTypes: true})
      .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse()
      .slice(0, maxDays)
      .map((n) => path.join(cloudRoot, n));
  } catch {
    /* 目录不存在返回空列表 */
  }
  out.push(...subs);
  return out;
}

export function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 待作答的云端文件桥任务（排除已 done / 已 expired / 已有 .ans.json 待收走的） */
export function listCloudPending({cloudRoot = defaultCloudRoot(), maxDays = 4} = {}) {
  const rows = [];
  for (const dir of candidateDirs(cloudRoot, maxDays)) {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.req.json')) continue;
      const stem = name.slice(0, -'.req.json'.length);
      if (!SAFE_STEM.test(stem)) continue;
      if (fs.existsSync(path.join(dir, `${stem}.done.json`)) || fs.existsSync(path.join(dir, `${stem}.expired.json`)))
        continue;
      if (fs.existsSync(path.join(dir, `${stem}.ans.json`))) continue;
      const body = readJsonSafe(path.join(dir, name));
      if (!body) continue;
      rows.push({
        kind: 'cloud',
        stem,
        task: body.task ?? null,
        createdAt: body.createdAt ?? null,
        requestFile: path.join(dir, name),
        answerFile: path.join(dir, `${stem}.ans.json`),
        why: body.why ?? null,
        lastRejection: body.lastRejection?.reason ?? null,
      });
    }
  }
  rows.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
  return rows;
}

/** 读一个云端待答任务的完整提示词与输入（供 AI --show 读取作答） */
export function readCloudTaskForAnswer({stem, cloudRoot = defaultCloudRoot(), maxDays = 30} = {}) {
  const s = String(stem ?? '').trim();
  if (!SAFE_STEM.test(s)) throw new Error(`非法的 stem：${s}`);
  for (const dir of candidateDirs(cloudRoot, maxDays)) {
    const file = path.join(dir, `${s}.req.json`);
    if (!fs.existsSync(file)) continue;
    const body = readJsonSafe(file);
    if (!body) throw new Error(`请求文件不是合法 JSON：${file}`);
    return {
      stem: s,
      task: body.task ?? null,
      requestFile: file,
      answerFile: path.join(dir, `${s}.ans.json`),
      input: body.input,
      messages: Array.isArray(body.messages) ? body.messages : [],
      answerFormat: body.answerFormat ?? '{"value": <按 messages 要求的 JSON>}',
      lastRejection: body.lastRejection ?? null,
    };
  }
  return null;
}
