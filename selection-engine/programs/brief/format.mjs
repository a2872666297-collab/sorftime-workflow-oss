// format.mjs — 日报排版的最小工具集
//
// 设计目标（用户会每天看这张日报）：
//   1) 数字要能一眼读懂：5 位数以上转"万/亿"，钱带币种符号，百分比一位小数。
//   2) 缺数据必须显式写"缺"，绝不允许 0 / 空单元格 / 空白冒充。所有格式化函数收到 null 都返回 MISSING。
//   3) 表格只放结论列，理由放表格下面的短句里——一屏里堆 10 列数据没人看。
import {CURRENCY_SYMBOL} from '../../platforms/core/schema.mjs';

/** 缺数据的统一标记。日报里出现"0"必须是真的 0，不是"没采到"。 */
export const MISSING = '缺';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 整数/件数：1e8 以上用亿，1e4 以上用万，其余四舍五入 */
export function fmtInt(v) {
  if (!isNum(v)) return MISSING;
  const abs = Math.abs(v);
  const trim = (s) => s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  if (abs >= 1e8) return `${trim((v / 1e8).toFixed(2))}亿`;
  if (abs >= 1e4) return `${trim((v / 1e4).toFixed(2))}万`;
  return String(Math.round(v));
}

/**
 * 金额：币种符号 + 紧凑格式（$8.45 / $894.55万）。
 * 币种符号跟着记录自己的币种走：Shopee 是菲律宾比索、1688 是人民币，一律印成 $ 就是印错数。
 * 日报不做汇率换算，所以非美元的金额只是换符号、不换数值。
 */
export function fmtMoney(v, {digits = 2, currency = 'USD'} = {}) {
  if (!isNum(v)) return MISSING;
  const symbol = CURRENCY_SYMBOL[currency] ?? (currency ? `${currency} ` : '$');
  // 亏的钱负号放在货币符号前面：-$62.67，不是 $-62.67（2026-12-08 日报「算过账的品」摆出亏损行才看见）
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs >= 1e4) return `${sign}${symbol}${fmtInt(abs)}`;
  const s = abs.toFixed(digits);
  return `${sign}${symbol}${s.endsWith('.00') ? s.slice(0, -3) : s}`;
}

/** 百分比：47.5%；负数照带负号 */
export function fmtPct(v, {digits = 1} = {}) {
  if (!isNum(v)) return MISSING;
  return `${v.toFixed(digits)}%`;
}

/** 带正负号的百分比：+32.98% / -29.17%（增幅、环比用，正负一眼可见）；0 不加号 */
export function fmtSignedPct(v, {digits = 1} = {}) {
  if (!isNum(v)) return MISSING;
  const s = v.toFixed(digits);
  return `${v > 0 ? '+' : ''}${s}%`;
}

/** 日期差的人话：0 天 → "今天"；否则"N 天前" */
export function fmtAgo(days) {
  if (!isNum(days)) return null;
  return days === 0 ? '今天' : `${days} 天前`;
}

/** Markdown 表格：单元格里的 | 会被转义，null 自动变"缺" */
export function mdTable(headers, rows, {align} = {}) {
  const esc = (v) =>
    String(v ?? MISSING)
      .replace(/\|/g, '\\|')
      .replace(/\n/g, ' ');
  const aligns = align ?? headers.map(() => '---');
  const lines = [`| ${headers.map(esc).join(' | ')} |`, `| ${aligns.join(' | ')} |`];
  for (const row of rows) lines.push(`| ${row.map(esc).join(' | ')} |`);
  return lines.join('\n');
}

/**
 * 时间一律印上海时间（yyyy-MM-dd HH:mm）。报告日是按上海时区算的，时间也按它印，
 * 否则晚上八点以后的采集会显示成"前一天"，和快照日期对不上。解析不了返回 null。
 */
export function shanghaiMinute(iso) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(t));
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

/**
 * 一条记录的来源：实拉/回放 + 时间（+ 原始文件）。
 * 避免出现"这批数据什么时候的"说不清；回放的必须写明是回放，不冒充今日实时。
 * @param {object|null} prov  行上的 provenance
 * @param {{withFile?:boolean}} [opts]  withFile=false 时省掉原始文件路径（表格单元格里放不下）
 */
export function sourceLabel(prov, {withFile = true} = {}) {
  if (!prov) return '来源未记录';
  const mode = prov.mode === 'replay' ? '回放' : '实拉';
  const tool = prov.tool ?? '?';
  const when = shanghaiMinute(prov.fetchedAt);
  const file = withFile && prov.sourceFile ? `（${prov.sourceFile}）` : '';
  return `${tool} ${mode}${when ? ` ${when}` : ''}${file}`;
}

/**
 * 一批行的来源汇总（load.mjs 的 sourceSummary 给的对象）→ 一句话。
 * 一批行往往来自几十次调用，逐条列没人看；说清"哪个工具、实采还是回放、最早到最晚、原始响应放在哪"就够。
 */
export function sourceLine(s) {
  if (!s || !s.rows) return MISSING;
  const bits = [s.tools.length ? s.tools.join(' / ') : '工具未记录'];
  const modes = s.modes.filter(Boolean);
  bits.push(
    !modes.length
      ? '来源未记录'
      : modes.includes('live') && modes.includes('replay')
        ? '实采+回放'
        : modes.includes('replay')
          ? '真实调用回放'
          : '实时采集',
  );
  const first = shanghaiMinute(s.firstAt);
  const last = shanghaiMinute(s.lastAt);
  if (first) bits.push(first === last ? first : `${first} – ${last}`);
  if (s.files.length === 1) bits.push(`原始响应 ${s.files[0]}`);
  else if (s.files.length > 1) {
    const dirs = [...new Set(s.files.map((f) => f.split('/').slice(0, -1).join('/')))];
    bits.push(
      dirs.length === 1
        ? `${s.files.length} 个原始响应在 ${dirs[0]}/`
        : `${s.files.length} 个原始响应（如 ${s.files[0]}）`,
    );
  }
  if (s.rows > s.withProvenance) bits.push(`${s.rows - s.withProvenance} 行未记录来源`);
  return bits.join(' · ');
}

/** 覆盖率描述：给"数据充分性"一句话（多少格实测/派生/缺） */
export function sufficiencyLine({measured = 0, derived = 0, missing = 0}) {
  const total = measured + derived + missing;
  if (!total) return '没有任何可比数据';
  return `实测 ${measured} 格 / 派生 ${derived} 格 / 缺 ${missing} 格（共 ${total} 格）`;
}
