// usage.mjs — 账户剩余额度（common_usage_query，与平台无关）
import {guardedCall} from './budget.mjs';
import {int} from './schema.mjs';

/** common_usage_query：剩余额度（整数）。-1 是哨兵 → null，不当作"额度用完" */
export function fromCreditUsage(raw) {
  const d = raw?.data ?? raw;
  return {creditLeft: int(d?.credit_left), raw: d};
}

export async function fetchCreditLeft() {
  return fromCreditUsage(await guardedCall('common_usage_query', {}));
}
