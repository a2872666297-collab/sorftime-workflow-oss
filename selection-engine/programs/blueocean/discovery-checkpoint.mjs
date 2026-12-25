// discovery-checkpoint.mjs — 蓝海发现阶段落盘断点（方向词翻榜 + 类目报告/走势）
// 同一个方案（同一 EXPERIMENT_KEY）崩溃/超时中断后原样重跑：已落盘的成功回包直接复用，不再重复扣积分。
// 断点是省积分的辅助：写盘/建目录失败只警告并退回进程内缓存，绝不让发现阶段失败或改变判定。
import {appendFileSync, existsSync, mkdirSync, readFileSync, rmSync} from 'node:fs';
import {dirname, join} from 'node:path';

export const DISCOVERY_CHECKPOINT_SCHEMA = 1;

/** 断点文件位置：out/blueocean/.checkpoints/<方案指纹>.discovery.jsonl */
export function discoveryCheckpointPath(REPO, experimentKey) {
  const key = String(experimentKey ?? '').trim();
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('缺少有效的方案指纹，不能定位发现阶段断点');
  return join(REPO, 'out', 'blueocean', '.checkpoints', `${key}.discovery.jsonl`);
}

export function potentialProductKey(args = {}) {
  return [
    'potential_product',
    args.amz_site ?? '',
    args.search_name ?? '',
    args.page ?? 1,
    args.price_min ?? '',
    args.price_max ?? '',
  ].join('|');
}

export function categoryReportKey(site, nodeId, name = '') {
  return ['category_report', site ?? '', String(nodeId ?? ''), String(name ?? '')].join('|');
}

export function categoryTrendKey(site, nodeId) {
  return ['category_trend', site ?? '', String(nodeId ?? '')].join('|');
}

/** 读断点：坏行/半行（崩溃时写了一半）与空回包跳过；同 key 以后写的为准。读失败返回空表。 */
export function loadDiscoveryCheckpoint(file) {
  const map = new Map();
  if (!file || !existsSync(file)) return map;
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return map;
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row?.v !== DISCOVERY_CHECKPOINT_SCHEMA || typeof row.key !== 'string' || !row.key) continue;
      if (!Object.prototype.hasOwnProperty.call(row, 'response')) continue;
      if (row.response === null || row.response === undefined) continue;
      map.set(row.key, row.response);
    } catch {
      /* 崩溃留下的半行跳过，不影响其它已落盘回包 */
    }
  }
  return map;
}

/** 打开断点写入器：set 立即追加写一行；写盘失败只警告一次并继续用内存缓存；返回写入后的 wire 值。 */
export function createDiscoveryCheckpoint(file, {onError} = {}) {
  const map = loadDiscoveryCheckpoint(file);
  let diskOk = true;
  let warned = false;
  const warn = (err) => {
    if (warned) return;
    warned = true;
    try {
      onError?.(err);
    } catch {
      /* 警告本身不许拖垮流程 */
    }
  };
  try {
    mkdirSync(dirname(file), {recursive: true});
  } catch (e) {
    diskOk = false;
    warn(e);
  }
  return {
    file,
    get size() {
      return map.size;
    },
    has(key) {
      return map.has(key);
    },
    get(key) {
      return map.has(key) ? map.get(key) : undefined;
    },
    set(key, response, meta = {}) {
      if (response === null || response === undefined) return response;
      let wire;
      try {
        wire = JSON.parse(JSON.stringify(response));
      } catch (e) {
        warn(e);
        return response;
      }
      if (wire === null || wire === undefined) return response;
      map.set(key, wire);
      if (diskOk) {
        try {
          const row = {v: DISCOVERY_CHECKPOINT_SCHEMA, key, at: new Date().toISOString(), ...meta, response: wire};
          appendFileSync(file, `${JSON.stringify(row)}\n`);
        } catch (e) {
          diskOk = false;
          warn(e);
        }
      }
      return wire;
    },
  };
}

/** 安全打开：路径/建目录失败时返回不落盘的进程内空断点，不影响主流程。 */
export function openDiscoveryCheckpoint(REPO, experimentKey, onError) {
  try {
    return createDiscoveryCheckpoint(discoveryCheckpointPath(REPO, experimentKey), {onError});
  } catch (e) {
    try {
      onError?.(e);
    } catch {
      /* ignore */
    }
    return {
      file: null,
      get size() {
        return 0;
      },
      has: () => false,
      get: () => undefined,
      set: (_key, response) => response,
    };
  }
}

/** 上一轮 started 且本方案断点有有效回包才允许自动续跑一次（连续 ≥2 条 started 要 --new-evidence）。 */
export function discoveryResumeInfo({
  blocker = null,
  newEvidence = '',
  REPO,
  experimentKey,
  priorStartedStreak = 1,
} = {}) {
  if (!blocker || blocker.state !== 'started' || String(newEvidence ?? '').trim()) return {count: 0, file: null};
  if (Number(priorStartedStreak) > 1) return {count: 0, file: null};
  try {
    const file = discoveryCheckpointPath(REPO, experimentKey);
    const count = loadDiscoveryCheckpoint(file).size;
    return {count, file: count > 0 ? file : null};
  } catch {
    return {count: 0, file: null};
  }
}

/** 完整跑完并写入完成回执后清掉断点，避免同方案的新一轮误用旧回包。 */
export function clearDiscoveryCheckpoint(REPO, experimentKey) {
  try {
    rmSync(discoveryCheckpointPath(REPO, experimentKey), {force: true});
    return true;
  } catch {
    return false;
  }
}
