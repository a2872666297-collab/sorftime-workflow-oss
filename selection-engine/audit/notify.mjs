// @ts-check
// audit/notify.mjs — 失败告警：本地台账 + 可选 webhook。
//
// 告警地址是密钥，只从环境变量读，不写日志、不写台账、不进仓库。
// 支持 SORFTIME_ALERT_FORMAT=generic|slack|feishu|dingtalk；没配 webhook 也会记账，
// 但 delivered=false，别把"记了本地台账"当成"人已经收到"。
import {appendFileSync, mkdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {redactSensitive} from '../runtime/trace.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_ALERT_LEDGER = join(repoRoot, 'out', 'audit', 'alerts.jsonl');
export const ALERT_FORMATS = Object.freeze(['generic', 'slack', 'feishu', 'dingtalk']);

/**
 * @param {string} format
 * @param {string} text
 * @param {{kind:string, day:string|null, at:string}} meta
 */
function payloadFor(format, text, meta) {
  if (format === 'slack') return {text};
  if (format === 'feishu') return {msg_type: 'text', content: {text}};
  if (format === 'dingtalk') return {msgtype: 'text', text: {content: text}};
  return {source: 'sorftime-workflow', kind: meta.kind, day: meta.day, at: meta.at, text};
}

/**
 * @param {{text:string, kind?:string, day?:string|null, now?:Date, webhook?:string, format?:string, fetchImpl?:((url:string, init:any)=>Promise<any>)|null, ledgerFile?:string, timeoutMs?:number}} opts
 */
export async function notifyAlert(opts) {
  if (!opts || typeof opts.text !== 'string' || !opts.text.trim()) throw new Error('notifyAlert 需要非空 text');
  const {
    text,
    kind = 'unknown',
    day = null,
    now = new Date(),
    webhook = process.env.SORFTIME_ALERT_WEBHOOK ?? '',
    format = process.env.SORFTIME_ALERT_FORMAT ?? 'generic',
    fetchImpl = null,
    ledgerFile = DEFAULT_ALERT_LEDGER,
    timeoutMs = 10000,
  } = opts;
  const at = now.toISOString();
  let delivered = false;
  let reason;

  if (!webhook) {
    reason = 'SORFTIME_ALERT_WEBHOOK 未配置';
  } else if (!ALERT_FORMATS.includes(format)) {
    reason = `不认识的告警格式：${format}`;
  } else if (process.env.SORFTIME_OFFLINE === '1' && !fetchImpl) {
    reason = '离线模式，没有发网络告警';
  } else {
    try {
      const doFetch = fetchImpl ?? fetch;
      const res = await doFetch(webhook, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify(payloadFor(format, text, {kind, day, at})),
        signal: AbortSignal.timeout(timeoutMs),
      });
      delivered = Boolean(res?.ok);
      reason = delivered ? 'ok' : `HTTP ${res?.status ?? '未知'}`;
    } catch (e) {
      reason = e instanceof Error && e.name === 'TimeoutError' ? '请求超时' : '网络错误';
    }
  }

  // 未送达时明确给人工巡检提示：落本地告警台账，不假称已送达
  const manualAction = delivered
    ? null
    : `请人工巡检：查看心跳汇总 out/heartbeat/${day ?? '<日期>'}.md 与错误日志，并配置环境变量 SORFTIME_ALERT_WEBHOOK 后才能自动推送（当前原因：${reason}）`;
  const record = {
    at,
    kind,
    day,
    delivered,
    reason,
    format,
    webhookConfigured: Boolean(webhook),
    manualAction,
    text: String(redactSensitive(text)).slice(0, 500),
  };
  let recorded = false;
  try {
    mkdirSync(dirname(ledgerFile), {recursive: true});
    appendFileSync(ledgerFile, `${JSON.stringify(record)}\n`);
    recorded = true;
  } catch {
    // 台账写不进去也不能盖过告警送达结果；调用方根据 recorded 报出
  }
  const action = recorded
    ? manualAction
    : `${manualAction ?? '告警未送达'}；且本地告警台账也写不进去（${ledgerFile}），务必人工巡检`;
  return {recorded, delivered, reason, format, kind, day, ledgerFile, manualAction: action};
}
