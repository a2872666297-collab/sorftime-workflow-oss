// cli-docs.mjs — 解析 sorftime-cli 本地 API 文档的 Response data 字段与 Credits consumed（离线只读）

/** 平台×端点联合键（如 amazon:ProductRequest、ali1688:ProductRequest），同名端点不跨平台共用文档。 */
export function cliDocKey(platform, endpoint) {
  return `${platform}:${endpoint}`;
}

/** CLI 文档文件名 → 平台标识（兼容带 .md、不带 .md、纯文件名或完整路径）。 */
export function cliPlatformOfFile(file) {
  const base = String(file ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/\.md$/i, '');
  if (base.startsWith('amazon')) return 'amazon';
  if (base === '1688-api') return 'ali1688';
  if (base === 'account') return 'account';
  if (base === 'shopee-api') return 'shopee';
  if (base === 'walmart-api') return 'walmart';
  if (base === 'temu-api') return 'temu';
  if (base === 'tiktok-api') return 'tiktok';
  if (base === 'social-api') return 'social';
  return 'other';
}

/** 按“平台×端点”取 CLI 文档；不回退到裸端点名，绝不跨平台借字段。 */
export function getCliDoc(cliDocs, platform, endpoint) {
  if (!cliDocs || !platform || !endpoint) return null;
  return cliDocs.get(cliDocKey(platform, endpoint)) ?? null;
}

function headingEndpointName(title, knownSet) {
  const usable = (n) => Boolean(n) && (!knownSet || knownSet.size === 0 || knownSet.has(n));
  const parens = [...String(title).matchAll(/\(([A-Za-z][A-Za-z0-9_]*)\)/g)].map((m) => m[1]).reverse();
  for (const p of parens) if (usable(p)) return p;
  const fw = String(title).match(/([A-Za-z][A-Za-z0-9_]*)\s*（[^）\n]*）\s*$/)?.[1] ?? null;
  return usable(fw) ? fw : null;
}

/** 从 Response data 正文提取显式声明的字段名；散文引用与代码块不硬抠字段。 */
function parseResponseFields(resp) {
  const fields = new Map();
  let inFence = false;
  for (const rawLine of String(resp).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line) continue;
    const single = rawLine.match(/^\s*-\s+\**`([A-Za-z_][\w.[\]]*)`\**\s*[：:—]\s*(.*)$/);
    if (single) {
      if (!fields.has(single[1].trim())) fields.set(single[1].trim(), single[2].trim());
      continue;
    }
    let body = rawLine.replace(/^\s*-\s+/, '').trim();
    const firstTick = body.indexOf('`');
    if (firstTick < 0) continue;
    const head = body.slice(0, firstTick).trim();
    if (/[：:]/.test(head) && !/[;；]/.test(head)) body = body.slice(firstTick).trim();
    if (!body.startsWith('`') && !body.startsWith('**`')) continue;
    for (const chunkRaw of body.split(/\s*(?:\/|;|；|、)\s*(?=\**`)/g)) {
      const chunk = chunkRaw.trim();
      const m = chunk.match(/^\**`([A-Za-z_][\w.[\]]*)`\**/);
      if (!m) continue;
      const name = m[1].trim();
      const desc = chunk
        .slice(m[0].length)
        .replace(/\*\*/g, '')
        .trim()
        .replace(/^[：:—]\s*/, '')
        .trim();
      if (!fields.has(name)) fields.set(name, /^[。.]$/.test(desc) ? '' : desc);
    }
  }
  return fields;
}

/**
 * 按 `### ... (Endpoint)` 或 `### ... Endpoint（说明）` 取响应字段与积分；键为 `平台:端点`，只在同平台内合并。
 * knownEndpoints 提供时只认索引内端点名（防目录/Recipe/domain 说明标题混入）；不把 Request parameters 混进字段。
 */
export function parseCliDocs(markdowns = [], {knownEndpoints = null} = {}) {
  const docs = new Map();
  const knownSet = knownEndpoints ? (knownEndpoints instanceof Set ? knownEndpoints : new Set(knownEndpoints)) : null;
  for (const {file = '', text = ''} of markdowns) {
    const platform = cliPlatformOfFile(file);
    const headingRe = /^(#{2,4})\s+([^\n]+?)\s*$/gm;
    const heads = [];
    for (const m of String(text).matchAll(headingRe)) {
      const name = headingEndpointName(m[2], knownSet);
      if (name) heads.push({level: m[1].length, name, start: m.index, bodyStart: m.index + m[0].length});
    }
    for (let i = 0; i < heads.length; i += 1) {
      const h = heads[i];
      let end = text.length;
      for (let j = i + 1; j < heads.length; j += 1) {
        if (heads[j].level <= h.level) {
          end = heads[j].start;
          break;
        }
      }
      const section = text.slice(h.bodyStart, end);
      const creditsRaw = section.match(/\*\*Credits consumed\*\*\s*[：:]\s*(\d+)/i)?.[1];
      const credits = creditsRaw === undefined ? null : Number(creditsRaw);
      const respMatch = section.match(
        /\*\*Response data\*\*\s*(?:\([^)\n]*\)|（[^）\n]*）)?\s*[：:]\s*([\s\S]*?)(?=\n\s*-\s+\*\*[^*]+\*\*(?:（[^）\n]*）|\([^)\n]*\))?\s*[：:]|\n---|\n#{2,4}\s|$)/i,
      );
      const fields = parseResponseFields(respMatch ? respMatch[1] : '');
      const key = cliDocKey(platform, h.name);
      const prev = docs.get(key);
      if (prev) {
        for (const [k, v] of fields) if (!prev.fields.has(k)) prev.fields.set(k, v);
        if (prev.credits === null && credits !== null) prev.credits = credits;
        if (file && !prev.files.includes(file)) prev.files.push(file);
      } else {
        docs.set(key, {platform, endpoint: h.name, fields, credits, files: file ? [file] : []});
      }
    }
  }
  return docs;
}
