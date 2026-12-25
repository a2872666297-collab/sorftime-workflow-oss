// duty-us.data.mjs — 美国关税快照与名称候选表（duty-us.mjs 的计算/联网核实逻辑从 duty-live 走，这里只放数据）。
/** 已核实的基础税率（MFN general） */
export const HTS_BASE_RATES = {
  '6307.90.98': {ratePct: 7, source: 'HTSUS 6307.90.98 general；CBP N226604 同类商品', verified: true},
  '6307.90.9891': {ratePct: 7, source: 'HTSUS 6307.90.9891 general（与 6307.90.98 同组）', verified: true},
  '4202.92.98': {ratePct: 17.6, source: 'HTSUS 4202.92 包袋类 general；归类需按实际商品核', verified: false},
  // 2026-12-02 核实（见 duty-us 文件头）：通用体育锻炼器材，弹力带走统计位 .30 "Other"
  '9506.91.00': {ratePct: 4.6, source: 'HTSUS 9506.91.00 general（hts.usitc.gov，2026-12-02 核实）', verified: true},
  '9506.91.00.30': {
    ratePct: 4.6,
    source: 'HTSUS 9506.91.00.30 general（与 9506.91.00 同组，2026-12-02 核实）',
    verified: true,
  },
  // 2026-12-18 审计补（F-016）：木质 / 陶瓷餐厨具。官网实时重拉：4419.90.91 general 3.2%、6911.10.80 general 20.8%
  '4419.90.91': {
    ratePct: 3.2,
    source: 'HTSUS 4419.90.91 general（hts.usitc.gov，2026-12-18 实时核实；木制餐厨具）',
    verified: true,
  },
  '6911.10.80': {
    ratePct: 20.8,
    source: 'HTSUS 6911.10.80 general（hts.usitc.gov，2026-12-18 实时核实；瓷制餐厨具）',
    verified: true,
  },
  // 2026-12-21 官方 USITC Chapter 82：剪刀归 8213（不是刀具 8211），8213.00.90 是 3¢/件 + 3% 的复合税。
  '8213.00.30': {
    ratePct: 4.3,
    specificUsdPerUnit: 0.017,
    source: 'HTSUS 8213.00.30 general（USITC，2026-12-21）',
    verified: true,
  },
  '8213.00.60': {
    ratePct: 8,
    specificUsdPerUnit: 0.08,
    source: 'HTSUS 8213.00.60 general（USITC，2026-12-21）',
    verified: true,
  },
  '8213.00.90': {
    ratePct: 3,
    specificUsdPerUnit: 0.03,
    source: 'HTSUS 8213.00.90 general（USITC，2026-12-21：3¢ each + 3%）',
    verified: true,
  },
};

/** 301 清单附加（按 8 位税号前缀匹配） */
export const SECTION_301 = [
  {
    htsPrefix: '63079098',
    list: 'List 4A',
    ratePct: 7.5,
    authority: '9903.88.15',
    source: 'USTR 301 List 4A；USITC 中国关税清单 6307.90.9891 → 9903.88.15',
    verified: true,
  },
  {
    htsPrefix: '95069100',
    list: 'List 4A',
    ratePct: 7.5,
    authority: '9903.88.15',
    source: 'USITC《China Tariffs》（Last Updated 2026-07-28）9506.91.00 → 9903.88.15；2026-12-02 核实',
    verified: true,
  },
  {
    htsPrefix: '420292',
    list: 'List 3',
    ratePct: 25,
    authority: '9903.88.03',
    source: 'USTR 301 List 3；包袋类 4202.92 适用 25%',
    verified: false,
  },
  {
    htsPrefix: '44199091',
    list: 'List 4A',
    ratePct: 7.5,
    authority: '9903.88.15',
    source: 'USITC《China Tariffs》（2026-12-18 实时重拉）4419.90.91 → 9903.88.15',
    verified: true,
  },
  {
    htsPrefix: '69111080',
    list: 'List 4A',
    ratePct: 7.5,
    authority: '9903.88.15',
    source: 'USITC《China Tariffs》（2026-12-18 实时重拉）6911.10.80 → 9903.88.15',
    verified: true,
  },
];

/** 对华附加（按原产国 + 生效日） */
export const CHINA_SURCHARGES = [
  {
    id: 'forced-labor-2026',
    ratePct: 12.5,
    effectiveFrom: '2026-07-24',
    source: '91 FR 47318：2026-07-24 起对中国原产商品加征 12.5%',
    verified: true,
  },
];

/** 归类候选：只给候选与依据，不替用户定归类 */
export const HTS_CANDIDATES = [
  {
    hts: '6307.90.98',
    match: /(basket|storage|organizer|fabric|textile|woven|quilted|laundry|收纳|篮|筐|织物|布艺)/i,
    label: '织物/编结制品（收纳篮、收纳盒等，非家具）',
    confidence: 'candidate',
    note: '与 CBP N226604 同类；最终归类以报关行为准',
  },
  {
    hts: '4202.92.98',
    match: /(bag|tote|backpack|handbag|pouch|包|袋)/i,
    label: '包袋类（纺织材料制）',
    confidence: 'candidate',
    note: '若商品实质是包袋而非收纳用品，归此类；税率明显更高',
  },
  {
    hts: '9506.91.00',
    match:
      /(resistance bands?|exercise bands?|pull[- ]?up|workout|fitness|yoga|exercise|gym|dumbbell|kettlebell|弹力带|健身|瑜伽|运动器材)/i,
    label: '通用体育锻炼器材（弹力带、瑜伽用品、健身器材等）',
    confidence: 'candidate',
    note: '9506.91.00.30 "Other"；2026-12-02 核实基础 4.6% + 301 List 4A 7.5%；最终归类以报关行为准',
  },
  {
    hts: '4419.90.91',
    match:
      /(?=.*(wood|wooden|timber|实木|木质|木制|木))(?=.*(tableware|kitchenware|coaster|tray|cutting board|chopping board|餐具|杯垫|托盘|砧板|菜板))/i,
    label: '木制餐厨具（木质杯垫、托盘、砧板等）',
    confidence: 'candidate',
    note: '2026-12-18 核实：基础 3.2% + 301 List 4A 7.5% + 对华附加 12.5% ≈ 23.2%（命中豁免则更低）；最终归类以报关行为准',
  },
  {
    hts: '6911.10.80',
    match:
      /(?=.*(ceramic|porcelain|stoneware|陶瓷|瓷))(?=.*(tableware|kitchenware|coaster|tray|dish|bowl|plate|餐具|杯垫|托盘|盘|碗))/i,
    label: '瓷制餐厨具（瓷杯垫、瓷盘、瓷碗等）',
    confidence: 'candidate',
    note: '2026-12-18 核实：基础 20.8% + 301 7.5% + 对华附加 12.5% = 40.8%；材质没确认前不要把木质/未知材质商品套进这一项；最终归类以报关行为准',
  },
  {
    hts: '8213.00.90',
    match:
      /(?=.*(scissors?|shears?|剪刀|厨房剪))(?=.*(kitchen|kitchenware|tailor|fabric|sewing|dressmak|craft|office|厨房|裁缝|手工|办公))/i,
    label: '剪刀、裁缝剪及类似剪（8213，不是刀具 8211）',
    confidence: 'candidate',
    note: 'USITC 8213.00.90 general 是 3¢/件 + 3% 的复合税；按从量部分折成等额从价计入，最终归类以报关行为准',
  },
];
