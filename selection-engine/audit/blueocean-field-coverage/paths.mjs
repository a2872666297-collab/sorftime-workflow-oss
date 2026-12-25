// paths.mjs — 离线字段覆盖矩阵：响应拆包、字段路径归并、类型/缺失统计、CLI 文档字段解析
// 纪律：只处理本地已有对象/文本；不调接口、不写留痕。doc 只作字段说明，不作为业务维度计数；
// 容器对象/对象数组不计叶子，数组里的对象用 [] 归一（如 data[].asin）；无表头位置数组保留 colN 位置名，不猜列义。
const IDENT_RE = /^[A-Za-z_$][\w$]*$/;
const MAX_SAMPLES = 3;
const MAX_SAMPLE_TEXT = 120;

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function baseType(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return 'array';
  const t = typeof v;
  return t === 'object' ? 'object' : t === 'number' && !Number.isFinite(v) ? 'nonfinite' : t;
}

function arrayTypeOf(arr) {
  const types = new Set(arr.filter((x) => x !== null && x !== undefined).map((x) => baseType(x)));
  if (!types.size) return 'array<empty>';
  return `array<${[...types].sort().join('|')}>`;
}

function shortValue(v) {
  if (typeof v === 'string') return v.length > MAX_SAMPLE_TEXT ? `${v.slice(0, MAX_SAMPLE_TEXT)}…` : v;
  if (Array.isArray(v)) return v.slice(0, 5);
  return v;
}

function addSample(field, sample) {
  if (field.samples.length >= MAX_SAMPLES) return;
  const key = JSON.stringify(sample);
  if (field.samples.some((x) => JSON.stringify(x) === key)) return;
  field.samples.push(sample);
}

export function createFieldAccumulator() {
  return new Map();
}

function ensureField(acc, path) {
  let f = acc.get(path);
  if (!f) {
    f = {
      path,
      valueCount: 0,
      nonNullCount: 0,
      nullCount: 0,
      zeroCount: 0,
      sentinelCount: 0,
      emptyArrayCount: 0,
      positional: false,
      positionIndex: null,
      types: new Set(),
      samples: [],
      description: null,
      descriptionSource: null,
    };
    acc.set(path, f);
  }
  return f;
}

function recordLeaf(acc, path, value, meta = {}) {
  if (!path) return;
  const f = ensureField(acc, path);
  f.valueCount += 1;
  if (value === null || value === undefined) {
    f.nullCount += 1;
    f.types.add('null');
  } else if (Array.isArray(value)) {
    f.nonNullCount += 1;
    f.types.add(arrayTypeOf(value));
    if (!value.length) f.emptyArrayCount += 1;
    addSample(f, shortValue(value));
  } else if (typeof value === 'number') {
    f.nonNullCount += 1;
    f.types.add(Number.isFinite(value) ? 'number' : 'nonfinite');
    if (value === 0) f.zeroCount += 1;
    if (value === -1 || value === -9999) f.sentinelCount += 1;
    addSample(f, value);
  } else if (typeof value === 'boolean') {
    f.nonNullCount += 1;
    f.types.add('boolean');
    addSample(f, value);
  } else {
    f.nonNullCount += 1;
    f.types.add(typeof value);
    const s = String(value);
    if (s === '-1' || s === '-9999') f.sentinelCount += 1;
    addSample(f, shortValue(s));
  }
  if (meta.positional) {
    f.positional = true;
    f.positionIndex = meta.positionIndex ?? f.positionIndex;
  }
}

function walkValue(acc, value, path) {
  if (value === null || value === undefined) {
    if (path) recordLeaf(acc, path, value);
    return;
  }
  if (Array.isArray(value)) {
    const nonNull = value.filter((x) => x !== null && x !== undefined);
    if (!nonNull.length) {
      if (path) recordLeaf(acc, path, value);
      return;
    }
    const allObjects = nonNull.every(isPlainObject);
    const allArrays = nonNull.every(Array.isArray);
    const allPrimitive = nonNull.every((x) => typeof x !== 'object');
    if (allObjects) {
      const child = path ? `${path}[]` : '[]';
      for (const item of nonNull) walkValue(acc, item, child);
      return;
    }
    if (allArrays) {
      // 无表头元组数组（如 CLI AsinSalesVolume / 实时 SERP）：按列保留 colN，不丢列也不编列名
      const base = path || '[]';
      for (const row of nonNull) {
        for (let i = 0; i < row.length; i += 1) {
          const colPath = `${base}[].col${i}`;
          const v = row[i];
          if (isPlainObject(v) || Array.isArray(v)) walkValue(acc, v, colPath);
          else recordLeaf(acc, colPath, v, {positional: true, positionIndex: i});
        }
      }
      return;
    }
    if (allPrimitive) {
      if (path) recordLeaf(acc, path, value);
      return;
    }
    if (path) recordLeaf(acc, path, value);
    const child = path ? `${path}[]` : '[]';
    for (const item of nonNull) {
      if (isPlainObject(item) || Array.isArray(item)) walkValue(acc, item, child);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      walkValue(acc, v, path ? `${path}.${k}` : k);
    }
    return;
  }
  if (path) recordLeaf(acc, path, value);
}

/** 按通道拆包：返回业务载荷、业务根路径、协议/额度/翻页元信息键。 */
export function splitEnvelope(response, channel) {
  if (!isPlainObject(response)) return {payload: null, rootPath: '', envelope: {}, emptyResponse: true};
  if (channel === 'cli') {
    const envelope = {};
    for (const [k, v] of Object.entries(response)) {
      if (k !== 'Data' && k !== 'data') envelope[k] = v;
    }
    const hasData = Object.prototype.hasOwnProperty.call(response, 'Data')
      ? 'Data'
      : Object.prototype.hasOwnProperty.call(response, 'data')
        ? 'data'
        : null;
    if (!hasData) return {payload: response, rootPath: '', envelope: {}, emptyResponse: false};
    return {payload: response[hasData], rootPath: hasData, envelope, emptyResponse: false};
  }
  const envelope = {};
  for (const [k, v] of Object.entries(response)) {
    if (k !== 'data' && k !== 'doc') envelope[k] = v;
  }
  if (Object.prototype.hasOwnProperty.call(response, 'data')) {
    return {payload: response.data, rootPath: 'data', envelope, emptyResponse: false};
  }
  // 没有 data 的 MCP 回包（如指令模板/非标准对象）：去掉 doc 后作为业务载荷
  const rest = {};
  for (const [k, v] of Object.entries(response)) if (k !== 'doc') rest[k] = v;
  return {
    payload: Object.keys(rest).length ? rest : null,
    rootPath: '',
    envelope,
    emptyResponse: !Object.keys(rest).length,
  };
}

/**
 * 把一次原始回包并入字段累计器。返回 {fields, envelopeKeys, emptyResponse, payloadShape}。
 * @param {Map<string,object>} acc 字段累计器（跨多次回包复用）
 */
export function collectResponseFields(acc, response, {channel = 'mcp'} = {}) {
  const {payload, rootPath, envelope, emptyResponse} = splitEnvelope(response, channel);
  const envelopeKeys = Object.keys(envelope);
  if (emptyResponse || payload === null || payload === undefined) {
    return {emptyResponse: true, envelopeKeys, payloadShape: 'empty'};
  }
  let payloadShape = 'object';
  if (Array.isArray(payload)) payloadShape = payload.length ? 'array' : 'empty-array';
  else if (typeof payload !== 'object') payloadShape = typeof payload;
  if (rootPath) walkValue(acc, payload, rootPath);
  else walkValue(acc, payload, '');
  return {emptyResponse: false, envelopeKeys, payloadShape};
}

function flattenDoc(doc, prefix = '', out = new Map()) {
  if (typeof doc === 'string') {
    if (prefix && !prefix.endsWith('docKey') && prefix !== 'docKey') out.set(prefix, doc);
    return out;
  }
  if (Array.isArray(doc)) {
    if (prefix) out.set(prefix, `[${doc.length} 项说明]`);
    return out;
  }
  if (isPlainObject(doc)) {
    for (const [k, v] of Object.entries(doc)) flattenDoc(v, prefix ? `${prefix}.${k}` : k, out);
  }
  return out;
}

/** 把回包 doc（键可能是扁平点路径，也可能是嵌套对象）展开成 path → 说明。 */
export function flattenDocMap(doc) {
  return flattenDoc(doc);
}

function pathTokens(path) {
  return String(path)
    .replace(/\[\d+\]/g, '[]')
    .replace(/\[\]/g, '')
    .split('.')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function stripRootTokens(tokens, rootPath) {
  if (!tokens.length) return tokens;
  const root = String(rootPath || '').toLowerCase();
  if (root && tokens[0] === root) return tokens.slice(1);
  if (tokens[0] === 'data') return tokens.slice(1);
  return tokens;
}

function alignDocPath(docPath, {rootPath, observedPaths, dataShape}) {
  const clean = String(docPath)
    .replace(/\[\d+\]/g, '[]')
    .replace(/\.$/, '');
  if (!clean || clean === 'docKey' || clean.endsWith('.docKey')) return {aligned: null, exact: false};
  const docTokens = stripRootTokens(pathTokens(clean), rootPath);
  let best = null;
  let bestScore = -1;
  let tie = false;
  for (const obs of observedPaths) {
    const obsTokens = stripRootTokens(pathTokens(obs), rootPath);
    if (!obsTokens.length) continue;
    if (obsTokens.length === docTokens.length && obsTokens.every((t, i) => t === docTokens[i])) {
      return {aligned: obs, exact: true};
    }
    // 文档里常带包装层名（如 Products.Title），按后缀对齐到真实路径（data[].Title）
    if (obsTokens.length < docTokens.length) {
      const offset = docTokens.length - obsTokens.length;
      const suffix = docTokens.slice(offset);
      if (suffix.every((t, i) => t === obsTokens[i])) {
        if (obsTokens.length > bestScore) {
          best = obs;
          bestScore = obsTokens.length;
          tie = false;
        } else if (obsTokens.length === bestScore && obs !== best) {
          tie = true;
        }
      }
    }
  }
  if (best && !tie) return {aligned: best, exact: true};
  // 没对齐到真实路径：按声明路径保留（标 docOnly，绝不冒充已观测）
  if (/^(data|Data)(\.|$)/.test(clean)) return {aligned: clean, exact: false};
  if (rootPath === 'Data') return {aligned: `Data.${clean}`, exact: false};
  if (dataShape === 'array' && IDENT_RE.test(clean)) return {aligned: `data[].${clean}`, exact: false};
  return {aligned: rootPath ? `${rootPath}.${clean}` : clean, exact: false};
}

function isContainerPath(path, docKeys, observedPaths) {
  for (const k of docKeys) {
    if (k === path) continue;
    if (k.startsWith(`${path}.`) || k.startsWith(`${path}[]`)) return true;
  }
  for (const p of observedPaths) {
    if (p.startsWith(`${path}.`) || p.startsWith(`${path}[]`)) return true;
  }
  return false;
}

/** 合并回包 doc 字段说明：匹配真实字段、给容器说明下传、补 docOnly 字段（valueCount=0）。 */
export function mergeDocFields(acc, doc, {rootPath = 'data', dataShape = 'object', envelopeKeys = []} = {}) {
  const docMap = doc instanceof Map ? doc : flattenDocMap(doc);
  if (!docMap.size) return;
  const observedPaths = [...acc.keys()];
  const normalizedKeys = [...docMap.keys()].map((k) => k.replace(/\[\d+\]/g, '[]'));
  const envelope = new Set(envelopeKeys);
  for (const [docPath, description] of docMap) {
    const cleanDoc = docPath.replace(/\[\d+\]/g, '[]');
    const first = cleanDoc.split('.')[0];
    if (envelope.has(first) && !/^(data|Data)(\.|$)/.test(cleanDoc)) continue;
    const {aligned} = alignDocPath(cleanDoc, {rootPath, observedPaths, dataShape});
    if (!aligned) continue;
    if (aligned === rootPath || aligned === 'data' || aligned === 'Data') {
      // 根容器说明下传给该根下的实际字段（如 AsinSalesVolume 的 Data 元组列）
      const prefix = `${aligned}[].`;
      for (const [p, f] of acc) {
        if (p.startsWith(prefix) && !f.description) {
          f.description = description;
          f.descriptionSource = 'doc-container';
        }
      }
      continue;
    }
    if (isContainerPath(cleanDoc, normalizedKeys, observedPaths)) {
      for (const [p, f] of acc) {
        if ((p.startsWith(`${aligned}.`) || p.startsWith(`${aligned}[]`)) && !f.description) {
          f.description = description;
          f.descriptionSource = 'doc-container';
        }
      }
      continue;
    }
    // 文档容器字段（如 sub_category）对应真实路径的嵌套元组列（data[].sub_category[].colN）：说明下传，不另造字段
    const docTokens = stripRootTokens(pathTokens(cleanDoc), rootPath);
    let childPaths = [];
    for (let start = 0; start < docTokens.length && !childPaths.length; start += 1) {
      const cand = docTokens.slice(start);
      if (!cand.length) continue;
      childPaths = observedPaths.filter((obs) => {
        const ot = stripRootTokens(pathTokens(obs), rootPath);
        return ot.length > cand.length && cand.every((t, i) => t === ot[i]);
      });
    }
    if (childPaths.length) {
      for (const p of childPaths) {
        const f = acc.get(p);
        if (f && !f.description) {
          f.description = description;
          f.descriptionSource = 'doc-container';
        }
      }
      continue;
    }
    const existing = acc.get(aligned);
    if (existing) {
      // 精确字段说明优先于父容器下传的泛说明
      if (!existing.description || existing.descriptionSource !== 'doc-field') {
        existing.description = description;
        existing.descriptionSource = 'doc-field';
      }
    } else {
      const f = ensureField(acc, aligned);
      f.description = description;
      f.descriptionSource = 'doc-field';
      f.docOnly = true;
    }
  }
}

export function finalizeFields(acc) {
  return [...acc.values()]
    .map((f) => ({
      path: f.path,
      canonicalKey: f.path.replace(/\[\d+\]/g, '[]').toLowerCase(),
      valueCount: f.valueCount,
      nonNullCount: f.nonNullCount,
      nullCount: f.nullCount,
      zeroCount: f.zeroCount,
      sentinelCount: f.sentinelCount,
      emptyArrayCount: f.emptyArrayCount,
      types: [...f.types].sort(),
      samples: f.samples,
      positional: f.positional === true,
      positionIndex: f.positionIndex,
      docOnly: f.docOnly === true,
      description: f.description || '',
      descriptionSource: f.descriptionSource || null,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}
