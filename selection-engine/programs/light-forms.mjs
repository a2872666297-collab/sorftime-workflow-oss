// light-forms.mjs — 轻小/薄软日用品形态词表（选品类目规则与蓝海方向词加权共用一份，避免两处漂移）
// 只影响排序/加权，不删类目、不改判定；属于本仓库自定口径（铁律 4）。
const CORE_LIGHT_FORMS = [
  'pad',
  'pads',
  'mat',
  'mats',
  'tray',
  'trays',
  'coaster',
  'coasters',
  'hook',
  'hooks',
  'clip',
  'clips',
  'strap',
  'straps',
  'label',
  'labels',
  'brush',
  'brushes',
  'divider',
  'dividers',
];

/** 薄/软/小件形态头词（有重量上限盲扫用；另含 liner） */
export const THIN_LIGHT_FORMS = new Set([...CORE_LIGHT_FORMS, 'liner', 'liners']);

/** 轻小形态词（蓝海方向词形态加权用；另含 pouch/sleeve/patch/stencil/stamp 系列） */
export const LIGHT_FORM_WORDS = new Set([
  ...CORE_LIGHT_FORMS,
  'pouch',
  'pouches',
  'sleeve',
  'sleeves',
  'patch',
  'patches',
  'stencil',
  'stencils',
  'stamp',
  'stamps',
]);
