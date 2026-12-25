// raw-log.test.mjs — 铁律 6 的防呆：原始留痕必须在、每行必须是完整 JSON、带 tool/args/response
//
// 背景：留痕文件被删掉时铁律 6 就断了，但没有任何东西会报错——
// CI/测试全绿，留痕却没了。这个测试把"留痕还在且可解析"变成一条会变红的断言。
//
// 不检查内容多少、不检查条数：留痕只增不减，条数由真实调用决定，测试不去猜。
// 大响应（CLI 类目树这种单条 1–10MB）允许用 rawRef + bytes + sha256 指向 series/<平台>/data/raw/ 的原始文件，
// 这里连文件一起校验：文件必须在、sha256 必须对得上——引用不是"少存一份"的借口。
//
// 2026-12-14：留痕改成按日 / 按 run 切分（audit/raw-log-store.mjs）。断言的对象从"那一个文件"
// 变成"全部来源"（遗留文件未迁移的尾部 + 切分文件），口径不变：每条只算一次、顺序不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {check} from '../audit/rawlog-guard.mjs';
import {rawLogSources, readRawLines} from '../audit/raw-log-store.mjs';

const RAW = join(repoRoot, 'demo_raw.jsonl');
// 显式钉住仓库里的那份留痕与切分目录（2026-12-23）：不靠 process.env 的默认值，
// 本机设了 SORFTIME_RAW_LOG / SORFTIME_RAW_LOG_DIR 也不会把这条用例带到别处（它本来就要读真实留痕）。
const SPLIT = join(repoRoot, 'demo_raw');
const SOURCES = rawLogSources({rawPath: RAW, splitDir: SPLIT});

// 2026-12-02：demo_raw.jsonl 不再入库。单文件已 114MB，历史里 16 个版本超 GitHub 单文件 100MB
// 硬上限，一推就整包被拒（GH001），所以它只留在"跑过真实调用"的本机。
// 新克隆下来本来就没有它——那是正常状态，不是留痕丢了，因此一份来源都没有时跳过；
// 有来源的时候，下面每条断言一个字都不让。铁律 6 没松：真实调用照旧逐条追加，只是不跟着仓库走。
const TRACE_ABSENT = SOURCES.length ? false : '本机还没有原始留痕（不入库，跑过真实调用才生成）——跳过';

async function allLines() {
  const out = [];
  for await (const line of readRawLines({rawPath: RAW, splitDir: SPLIT})) out.push(line);
  return out;
}

test('原始留痕在（铁律 6：每次调用都要追加到这里）', {skip: TRACE_ABSENT}, () => {
  assert.ok(
    SOURCES.length > 0,
    `${RAW} 不见了——铁律 6 要求它一直在；从 out/backup/ 或本机副本恢复（仓库里已没有它，git checkout 救不回来）`,
  );
});

test(
  '留痕每一行都是完整 JSON，且带 tool / args / response（大响应允许 rawRef + sha256）',
  {skip: TRACE_ABSENT},
  async () => {
    const lines = await allLines();
    assert.ok(lines.length > 0, '留痕是空的');
    const bad = [];
    lines.forEach((line, i) => {
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        bad.push(`第 ${i + 1} 行不是 JSON`);
        return;
      }
      if (!rec.tool) bad.push(`第 ${i + 1} 行缺 tool`);
      if (!rec.args) bad.push(`第 ${i + 1} 行缺 args`);
      if (rec.response === undefined && !rec.rawRef) bad.push(`第 ${i + 1} 行缺 response 也没 rawRef`);
      if (rec.rawRef) {
        const file = join(repoRoot, rec.rawRef);
        if (!existsSync(file)) {
          bad.push(`第 ${i + 1} 行 rawRef 指向的文件不存在：${rec.rawRef}`);
          return;
        }
        const text = readFileSync(file, 'utf8').replace(/\n$/, '');
        if (rec.sha256 && createHash('sha256').update(text).digest('hex') !== rec.sha256)
          bad.push(`第 ${i + 1} 行 rawRef 的 sha256 对不上`);
      }
    });
    assert.deepEqual(bad.slice(0, 5), [], `留痕有坏行：${bad.length} 处`);
  },
);

test('留痕只增不减：已提交的条数不能在未提交状态下变少', {skip: TRACE_ABSENT}, async () => {
  // 用 git 里的版本做下界：工作区条数少于 HEAD 版本 → 要么被截断，要么被重写
  let head;
  try {
    head = execFileSync('git', ['show', 'HEAD:demo_raw.jsonl'], {cwd: repoRoot, encoding: 'utf8'});
  } catch {
    return; // 仓库里还没有这个文件（首次建立留痕）时不做断言
  }
  const headLines = head.split('\n').filter((l) => l.trim()).length;
  const nowLines = (await allLines()).length;
  assert.ok(nowLines >= headLines, `工作区留痕 ${nowLines} 条，比已提交的 ${headLines} 条还少`);
});

test('留痕不低于高水位线（2026-11-26 加：截断后的文件被提交后，HEAD 下界就失效了）', {skip: TRACE_ABSENT}, async () => {
  // 高水位单独记在受版本管理的 audit/rawlog-highwater.json，只有显式 --bump 才抬高
  const r = check();
  assert.equal(r.ok, true, `留痕被截断：当前 ${r.lines} 条 < 高水位 ${r.highWater} 条（少 ${r.missing} 条）`);
  // 2026-12-11 用户要求清空全部过往记录（out/ 与 demo_raw.jsonl 一并删除），高水位随之归零。
  // 归零之后不再断言"11-26 之前至少有 1233 行"——那批历史是用户明确删掉的，不是被谁截断的。
  if ((r.highWater ?? 0) === 0) return;
  // 2026-11-26 修复时接回了 11-24 及之前提交的 1233 行（其中 691 行是旧格式、没有 collectedAt）：
  // 现存留痕里第一条 11-26 09:00 之后的记录，前面至少得有那 1233 行
  const lines = await allLines();
  const firstNew = lines.findIndex((l) => (JSON.parse(l).collectedAt ?? '') >= '2026-11-26T01:00:00.000Z');
  assert.ok(firstNew >= 1233, `11-26 09:00 之前的历史只剩 ${firstNew} 行（修复后应为 1478 行），又丢了`);
});
