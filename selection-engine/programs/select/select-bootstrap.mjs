// programs/select/select-bootstrap.mjs — 选品入口启动预检（留痕备份、参数解析、汇率快照与预设列表）
import {backupIfShrunk} from '../../audit/rawlog-guard.mjs';
import {parseArgs} from '../shared.mjs';
import {SELECT_PRESETS} from './presets.mjs';

export async function bootstrapSelect(argv) {
  // 原始留痕被外部清过：先备份再警告（2026-12-01，多次被清之后加的自检）
  try {
    const raw = backupIfShrunk();
    if (!raw.ok) {
      const where = raw.backedUp ? `，已备份到 ${raw.backedUp}` : '';
      console.log(`⚠️ demo_raw.jsonl 被外部清过：${raw.lines} 行 < 高水位 ${raw.highWater} 行${where}`);
    }
  } catch {
    // 留痕自检本身出错（读不到留痕文件等）也不拦开跑：外部清理不该让业务停摆
  }
  const args = parseArgs(argv);
  // 实时汇率（2026-12-11 用户定调"必须联网"）：选品要折算站价/成本，先取一次快照
  let fxReady = false;
  try {
    const {ensureFx, currentFx} = await import('../../economics/fx-live.mjs');
    await ensureFx().catch(() => null);
    fxReady = Boolean(currentFx()?.ok);
  } catch {
    /* 取不到按"没网"处理，下面会拦 */
  }
  // 组合视图（2026-11-30）：--portfolio 只读台账 + 现取走势，不重新选品。
  // 其它参数保持原样（预设仍决定平台 / 站点 / 适配器，--portfolio-limit 只截组合条数）。
  const portfolio = Boolean(args.portfolio);
  let listed = false;
  if (args.help || args.list) {
    listed = true;
    for (const [key, p] of Object.entries(SELECT_PRESETS))
      console.log(`${String(p.num).padStart(2)}  ${key.padEnd(32)} ${p.platform.padEnd(8)} ${p.name}`);
  }
  return {args, fxReady, portfolio, listed};
}

// 取不到实时汇率就不算（2026-12-11 用户定调）：宁可停下要求给网络，不拿固定假设算出一个假毛利
export function assertFxReady(fxReady) {
  if (!fxReady) {
    throw new Error(
      '没取到实时汇率：选品算账必须联网。请给这台机器网络后重跑；只想看市场数据用 market / brief，那两个不算账。',
    );
  }
}
