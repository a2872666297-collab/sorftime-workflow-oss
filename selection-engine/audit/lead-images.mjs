// audit/lead-images.mjs — 清单的图落盘 + 离线图墙 + "图看过没有"的章。
// 为什么有这个：清单 md / html 里的图是热链，离线打不开；"出清单前先自己把图看一遍"
// 这条规矩之前没有工具支撑，看没看过没有记录，谁都没法查。
// 这不是 Sorftime 调用：只把清单行里已经带着的主图地址（亚马逊 CDN 的缩略图，见 picks-sheet.mjs 的 thumbUrl）
// 下到本地，不花积分、不写 demo_raw.jsonl。下载函数可注入，离线测试不碰网络。
import fs from 'node:fs';
import path from 'node:path';
import {CROWDED_LABEL, LEAD_LABEL, thumbUrl} from './picks-sheet.mjs';

/** 同时最多下几张：图片 CDN 不在乎并发，多了也是白占带宽 */
export const IMAGE_CONCURRENCY = 4;
/** 单张的超时和大小上限：下载的是缩略图，几十 KB 的事，超了多半是拿错了原图或被墙 */
export const IMAGE_TIMEOUT_MS = 15000;
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

/** 编号当文件名：别的平台的编号可能有怪字符，换掉 */
export const safeName = (id) => String(id ?? '').replace(/[^A-Za-z0-9._-]/g, '_');

/** 限长读响应体：超过单张上限立刻断，不等下完才发现 */
async function readBody(body, maxBytes) {
  if (!body) throw new Error('响应没有内容');
  const chunks = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk?.length ?? chunk?.byteLength ?? 0;
    if (total > maxBytes) throw new Error(`超过单张 ${maxBytes} 字节上限`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * 下载一张图。失败重试一次；超时、非图片、超大小、空响应都算失败，原因带回来。
 * fetchImpl 可注入（离线测试不碰网络）。
 */
export async function fetchOne(
  url,
  {fetchImpl = fetch, timeoutMs = IMAGE_TIMEOUT_MS, maxBytes = IMAGE_MAX_BYTES} = {},
) {
  let lastReason = '没试';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error(`${timeoutMs}ms 内没下完`)), timeoutMs);
    try {
      const res = await fetchImpl(url, {signal: ctrl.signal});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = String(res.headers?.get?.('content-type') ?? '');
      if (type && !/^image\//i.test(type)) throw new Error(`不是图片（content-type ${type}）`);
      const buf = await readBody(res.body, maxBytes);
      if (!buf.length) throw new Error('空响应');
      return {ok: true, bytes: buf.length, buf};
    } catch (err) {
      lastReason = String(err?.message ?? err).slice(0, 120);
    } finally {
      clearTimeout(timer);
    }
  }
  return {ok: false, reason: lastReason};
}

/** 清单里要看图的组：线索、类目难进（从线索里拿出来的）、备胎。不碰的、剔除的、并掉的不看 */
export function collectItems(picks) {
  const out = [];
  const take = (list, group) => {
    for (const x of Array.isArray(list) ? list : []) {
      if (!x?.id) continue;
      out.push({id: String(x.id), title: String(x.title ?? ''), group, image: x.image ?? null});
    }
  };
  take(picks?.leads, LEAD_LABEL);
  take(picks?.crowded, CROWDED_LABEL);
  take(picks?.backups, '备胎');
  return out;
}

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** 离线图墙：固定大小的格子，每格编号 + 标题 + 分组；下砸了、没图的单独列出。只有本地文件，断网也能开 */
export function renderGallery({day, items, stamp = null}) {
  const ok = items.filter((x) => x.status === 'ok' || x.status === 'kept');
  const failed = items.filter((x) => x.status === 'failed');
  const missing = items.filter((x) => x.status === 'missing');
  const cell = (x) =>
    `<div class="cell"><div class="pic"><img src="images/${esc(path.basename(x.file ?? ''))}" alt=""></div><div class="gid">${esc(x.id)}</div><div class="gtitle">${esc(x.title)}</div><div class="ggroup">${esc(x.group)}</div></div>`;
  const section = (title, list, note = '') =>
    list.length
      ? `<h2>${esc(title)} <b>${list.length}</b>${note ? `<small>${esc(note)}</small>` : ''}</h2><div class="grid">${list.map(cell).join('')}</div>`
      : '';
  const GROUP_ORDER = [LEAD_LABEL, CROWDED_LABEL, '备胎'];
  const groups = GROUP_ORDER.map((g) => [g, ok.filter((x) => x.group === g)]).filter(([, list]) => list.length);
  const stampLine = stamp?.reviewedAt
    ? `<p class="stamp ok">图已看过：${esc(stamp.reviewedAt)}（lead-images 盖章）</p>`
    : `<p class="stamp">图还没人看过：把下面这些图过一遍再往下走。</p>`;
  const bad = [
    failed.length
      ? `<h2>下载失败 <b>${failed.length}</b></h2><ul class="bad">${failed.map((x) => `<li>${esc(x.id)}｜${esc(x.group)}｜${esc(x.reason ?? '失败')}｜<span class="url">${esc(x.image ?? '')}</span></li>`).join('')}</ul>`
      : '',
    missing.length
      ? `<h2>没图的 <b>${missing.length}</b></h2><ul class="bad">${missing.map((x) => `<li>${esc(x.id)}｜${esc(x.group)}｜清单行里没带主图</li>`).join('')}</ul>`
      : '',
  ].join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>线索图墙（${esc(day)}）</title>
<style>
body{margin:0;padding:24px;font:14px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#222;background:#fafafa}
h1{font-size:20px;margin:0 0 4px}
h2{font-size:16px;margin:26px 0 10px;padding-bottom:6px;border-bottom:2px solid #333}
h2 small{font-weight:normal;color:#777;margin-left:10px;font-size:13px}
.stamp{margin:8px 0 0;padding:8px 12px;background:#fff;border:1px solid #e3e3e3;border-radius:8px;max-width:720px}
.stamp.ok{border-color:#b7dfc3;color:#1e6b36}
.grid{display:flex;flex-wrap:wrap;gap:12px}
.cell{width:230px;height:330px;background:#fff;border:1px solid #e3e3e3;border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:4px}
.pic{width:214px;height:214px;display:flex;align-items:center;justify-content:center;background:#fff;border:1px solid #f0f0f0;border-radius:6px;overflow:hidden}
.pic img{max-width:100%;max-height:100%;object-fit:contain}
.gid{font-size:12px;color:#999}
.gtitle{font-size:12px;line-height:1.35;flex:1;overflow:hidden}
.ggroup{font-size:11px;color:#555;background:#f1f1f1;border-radius:999px;padding:1px 8px;align-self:flex-start}
.bad{color:#8a1c1c;font-size:12px;max-width:900px}
.url{color:#999;word-break:break-all}
</style>
</head>
<body>
<h1>线索图墙（${esc(day)}）</h1>
<p class="note">"${esc(LEAD_LABEL)}"只说明过了初筛、没被排除：拿货价、头程、关税、专利都还没核，不是"值得做"。先后不是推荐强度。</p>
${stampLine}
${groups.map(([g, list]) => section(g, list)).join('')}
${bad}
</body>
</html>
`;
}

/**
 * 把清单里的图下到 <dir>/<编号>.jpg，再出离线图墙。返回每张的状态和计数。
 * download 可注入（默认 fetchOne）；已下过的文件不重复下（--force 才重下）。
 */
export async function downloadImages(
  picks,
  {
    dir,
    htmlPath = null,
    day = null,
    download = fetchOne,
    concurrency = IMAGE_CONCURRENCY,
    thumbWidth = 300,
    force = false,
    log = null,
  } = {},
) {
  const items = collectItems(picks).map((x) => ({
    ...x,
    file: path.join(dir, `${safeName(x.id)}.jpg`),
    status: 'missing',
    reason: null,
    bytes: 0,
  }));
  fs.mkdirSync(dir, {recursive: true});
  const hasLocal = (x) => fs.existsSync(x.file) && fs.statSync(x.file).size > 0;
  // 清单行里没带主图、但之前下图时本地已经有了（照记分牌登记找回来的线索就是这种）：直接用本地那张，不算"没图"
  for (const x of items) {
    if (x.image || !hasLocal(x)) continue;
    x.status = 'kept';
    x.reason = '清单行里没带主图，用之前下到本地的那张';
  }
  const todo = items.filter((x) => x.image);
  let at = 0;
  const worker = async () => {
    while (at < todo.length) {
      const x = todo[at];
      at += 1;
      if (!force && hasLocal(x)) {
        x.status = 'kept';
        continue;
      }
      const url = thumbUrl(x.image, thumbWidth);
      const r = await download(url, x);
      if (r?.ok) {
        fs.writeFileSync(x.file, r.buf);
        x.status = 'ok';
        x.bytes = r.bytes ?? r.buf?.length ?? 0;
      } else if (hasLocal(x)) {
        // 重下没成、本地原来那张还在：沿用原来那张，不算失败（2026-12-08：--force 重下时一张超时，图墙上那条就被挪进"下载失败"了，可图其实好好的在本地）
        x.status = 'kept';
        x.reason = `重下没成（${r?.reason ?? '下载失败'}），沿用之前下到本地的那张`;
      } else {
        x.status = 'failed';
        x.reason = r?.reason ?? '下载失败';
      }
    }
  };
  // 并发上限：就开 concurrency 个工人，每个工人一次领一张，同时下的张数不会超过它
  await Promise.all(Array.from({length: Math.max(1, Math.min(concurrency, todo.length || 1))}, worker));
  const url = htmlPath ?? path.join(path.dirname(dir), 'lead-images.html');
  fs.writeFileSync(url, renderGallery({day: day ?? picks?.day ?? '', items}));
  const count = (status) => items.filter((x) => x.status === status).length;
  const stats = {
    total: items.length,
    downloaded: count('ok'),
    kept: count('kept'),
    failed: count('failed'),
    missing: count('missing'),
  };
  if (log)
    log(
      `图落盘：${stats.total} 条要看（下成 ${stats.downloaded}、已有 ${stats.kept}、失败 ${stats.failed}、没图 ${stats.missing}）→ ${url}`,
    );
  return {items, stats, htmlPath: url};
}

const STAMP_RE = /^> 图(已看过|还没人看过)：/;

/**
 * "图看过没有"的章：时间写进清单 json（imageReview.reviewedAt）和 md 头部。
 * reviewedAt 给 null 就是"还没人看过"，照样写进头部——看过没有要有据可查，没看过也要看得出来。
 */
export function stampReview({mdPath, jsonPath, reviewedAt = null, log = null} = {}) {
  const line = reviewedAt
    ? `> 图已看过：${reviewedAt}（lead-images 盖章；离线图墙：lead-images.html）。`
    : `> 图还没人看过：出清单后先把图过一遍（离线图墙：lead-images.html），看完跑 \`node selection-engine/audit/leads-pipeline.mjs --day=<日期> --reviewed\` 盖章。`;
  let mdUpdated = false;
  try {
    const text = fs.readFileSync(mdPath, 'utf8');
    const lines = text.split('\n');
    const old = lines.findIndex((l) => STAMP_RE.test(l));
    if (old >= 0) lines[old] = line;
    else {
      const h1 = lines.findIndex((l) => l.startsWith('# '));
      const at = h1 >= 0 ? h1 + 1 : 0;
      lines.splice(at, 0, '', line);
    }
    fs.writeFileSync(mdPath, lines.join('\n'));
    mdUpdated = true;
  } catch (err) {
    if (log) log(`盖章写不进清单 md：${String(err?.message ?? err).slice(0, 80)}`);
  }
  let jsonUpdated = false;
  try {
    const picks = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    picks.imageReview = {reviewedAt: reviewedAt ?? null, stampedAt: new Date().toISOString(), via: 'lead-images'};
    fs.writeFileSync(jsonPath, `${JSON.stringify(picks, null, 1)}\n`);
    jsonUpdated = true;
  } catch (err) {
    if (log) log(`盖章写不进清单 json：${String(err?.message ?? err).slice(0, 80)}`);
  }
  return {ok: mdUpdated || jsonUpdated, mdUpdated, jsonUpdated, reviewedAt: reviewedAt ?? null};
}
