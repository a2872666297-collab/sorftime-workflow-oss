// select-settings-validators.mjs — select settings 的参数解析/校验（从 select-settings.mjs 拆出，行为不变）
import {numArg} from '../shared.mjs';

export function parseReturnRate(args) {
  const v = numArg(args['return-rate'], null);
  if (v === null) return null;
  if (!(v >= 0 && v <= 60)) throw new Error(`--return-rate 要在 0–60 之间（收到 ${v}）`);
  return v;
}

export function parseAssumeWeightKg(args) {
  const v = numArg(args['assume-weight-kg'], null);
  if (v === null) return null;
  if (!(v > 0 && v <= 50)) throw new Error(`--assume-weight-kg 要大于 0、不超过 50（收到 ${v}）`);
  return v;
}

export function parseAssumeFulfillmentUsd(args) {
  const v = numArg(args['assume-fulfillment-usd'], null);
  if (v === null) return null;
  if (!(v > 0 && v <= 200)) throw new Error(`--assume-fulfillment-usd 要大于 0、不超过 200（收到 ${v}）`);
  return v;
}

export function parseAssumeAdShare(args) {
  const v = numArg(args['assume-ad-share'], null);
  if (v === null) return null;
  if (!(v > 0 && v <= 90)) throw new Error(`--assume-ad-share 要大于 0、不超过 90（收到 ${v}）`);
  return v;
}

export function parseTemuMode(args) {
  const v = String(args['temu-mode'] ?? 'full')
    .trim()
    .toLowerCase();
  if (v !== 'full' && v !== 'semi') throw new Error(`--temu-mode 只认 full（全托管）或 semi（半托管），收到 ${v}`);
  return v;
}

export function parseTemuSupplyPriceCny(args) {
  const v = numArg(args['temu-supply-price'], null);
  if (v === null) return null;
  if (!(v > 0 && v <= 100000)) throw new Error(`--temu-supply-price 要大于 0、不超过 100000（收到 ${v}）`);
  return v;
}

export function parseTemuCommissionPct(args) {
  const v = numArg(args['temu-commission-pct'], null);
  if (v === null) return null;
  if (!(v >= 0 && v <= 100)) throw new Error(`--temu-commission-pct 要在 0–100 之间（收到 ${v}）`);
  return v;
}

export function parseTemuShippingFeeUsd(args) {
  const v = numArg(args['temu-shipping-fee'], null);
  if (v === null) return null;
  if (!(v >= 0 && v <= 1000)) throw new Error(`--temu-shipping-fee 要在 0–1000 之间（收到 ${v}）`);
  return v;
}

export function parseTemuDomesticFreightCny(args) {
  const v = numArg(args['temu-domestic-freight'], null);
  if (v === null) return null;
  if (!(v >= 0 && v <= 1000)) throw new Error(`--temu-domestic-freight 要在 0–1000 之间（收到 ${v}）`);
  return v;
}
