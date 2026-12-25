// ali1688/config.mjs — 1688 采购侧的假设（全部 source:'config'）
//
// 这里没有一个数是平台实测的：1688 工具只给价格和起订量，**不给重量、头程费、关税**。
// 所以本文件的每个值都是"我们的假设"，集中在这里、可改、带版本。
// 2026-11-26 瘦身：头程单价不再放这里（原来这里一套、economics/config.mjs 一套、chargeable-weight.mjs 一套，
// 互相打架），统一到 economics/freight-rates.mjs；关税给税号时走 economics/duty-us.mjs 的官方分层。
//
// 改动纪律：任何数值变了就改 version 并在 notes 里写清依据；不要用"行业平均"这类无法验证的说法。

/** 汇率：人民币每 1 美元。**历史占位，已停用**——实际换算走 economics/fx-live.mjs 的实时汇率
 *  （2026-12-11 起必须联网）；没有实时汇率到岸成本就算不出，拿它顶的那条老路已经删了。 */
export const DEFAULT_EXCHANGE_RATE = {
  usdCny: 7.2,
  source: 'config',
  asOf: '2026-11-24',
  note: '兜底假设，非实时汇率；实时汇率见 economics/fx-live.mjs，取不到才用它',
};

export const SUPPLY_ASSUMPTIONS = {
  version: '2026-11-26',
  exchangeRate: DEFAULT_EXCHANGE_RATE,

  /** 关税：不给税号时按 0 计，明确当作"未计"而不是"免关税" */
  duty: {
    rate: 0,
    hts: null,
    origin: 'CN',
    source: 'config',
    note: '默认 0% = 未计目的国关税/增值税；传 duty.hts（如 6307.90.98）按官方分层税率算（economics/duty-us.mjs）',
  },

  /** 贴标、质检、打包等杂费（元/件） */
  handling: {
    perUnitCny: 0,
    source: 'config',
    note: '默认 0 = 未计；实际常在 0.3-1.5 元/件',
  },

  /** 损耗率（比例，0.02 = 2%） */
  loss: {
    rate: 0,
    source: 'config',
    note: '默认 0 = 未计；计入时用 (1 + loss.rate) 放大采购成本',
  },
};
