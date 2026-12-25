// certification-non-us.mjs — 欧盟 / 英国 / 日本 / 澳洲的合规门槛（美国站之外）。
//
// 拆分依据：
//   certification-matrix.mjs 第 15 行自己写着「本文件只覆盖**美国站**。欧盟 GPSR/CE、日本 PSE、
//   澳洲 RCM 各自一套，混着写就是错」。这个拆分是对的——所以这里单独建一份，而不是往那份里混。
//
// 覆盖程度（2026-11-27 核对）：
//   - 欧盟：GPSR + EPR + CE
//   - 英国：UKCA / CE 双轨
//   - 日本：PSE（457 品目 = 特定 116 + 非特定 341）、技適
//   - 澳洲：RCM + 责任供应商（EESS / ACMA）
//
// **最容易搞错的一条**：英国并没有"脱欧就必须换 UKCA"。英国继续承认 CE，
// 商家可以自己选用 UKCA 还是 CE 那套流程（依据 The Product Safety and Metrology (Amendment) Regulations 2024）。
//
// 纪律：合规是**成本项**，不是禁区（与 certification-matrix 一致）。命中只进 check，绝不进 stop。

export const NON_US_AS_OF = '2026-11-27';
export const NON_US_VERSION = 1;

/** 置信度含义：official=平台/监管官方页原文；documented=有明确法规名但我们没逐条核；unverified=只确认存在，细节未核 */
export const NON_US_RULES = Object.freeze([
  // ------------------------------------------------------------------ 欧盟
  {
    id: 'eu-gpsr',
    region: 'EU',
    name: 'GPSR（通用产品安全法规）',
    appliesTo: '在欧盟销售的大部分非食品类消费品',
    what: [
      '指定**欧盟责任人**（EU Responsible Person），作为市场监管机构的联络点',
      '提交制造商信息',
      '每个你销售的亚马逊欧洲店铺都要单独填，即使几个国家用的是同一个责任人',
    ],
    since: '2024-12',
    consequence: '缺欧盟责任人信息，商品在 EU 站点会被拦',
    confidence: 'official',
  },
  {
    id: 'eu-epr',
    region: 'EU',
    name: 'EPR（生产者责任延伸）',
    appliesTo: '包装、电子电气（WEEE）、电池等分类，按国家分别注册',
    what: [
      '把有效的 EPR 注册号上传到卖家后台',
      '涉及的欧洲站点包括 de / fr / co.uk / es / it / nl / at / be / pl / se 等（以官方当期名单为准）',
    ],
    since: null,
    consequence: '没有有效 EPR 注册号，亚马逊**可能下架 listing 或暂扣货款**',
    confidence: 'official',
    caveat: '亚马逊有「EPR 代付服务」，但官方明确说明**不承担你履行 EPR 义务的责任**——代付不等于合规',
  },
  {
    id: 'eu-ce',
    region: 'EU',
    name: 'CE 标识',
    appliesTo: '落入具体指令范围的产品（玩具、电子电气 EMC/LVD、PPE、医疗器械、机械等）',
    what: ['按适用指令做符合性评定', '出具符合性声明（DoC）', '加贴 CE 标识'],
    since: null,
    consequence: '该带 CE 而不带，或没做符合性评定，属不合规投放市场',
    confidence: 'documented',
    caveat: '**不是所有产品都要 CE**。要不要 CE 取决于品类落在哪条指令里——这必须按具体品类核，别一刀切',
  },
  {
    id: 'uk-note',
    region: 'UK',
    name: '英国站与北爱尔兰的坑',
    appliesTo: '在英国站销售、且需要填欧盟责任人的卖家',
    what: ['英国站后台**不能填欧盟责任人信息**'],
    since: null,
    consequence: '想覆盖北爱尔兰市场的，要单独确认走哪条路径',
    confidence: 'official',
    // 这条是"关于英国店的一个官方事实"，不是"英国站的合规要求"——
    // 不能因为它把 UK 算进"已核实的合规地区"，否则会让人以为 UKCA 也核过了
    requirement: false,
  },
  // ------------------------------------------------------------------ 英国
  {
    id: 'uk-ukca-ce',
    region: 'UK',
    name: 'UKCA / CE（英国大不列颠市场）',
    appliesTo: '受英国产品法规约束的品类：20 多类"新方法"商品，另加气雾剂、铁路等',
    what: [
      '英国**继续承认 CE 标识**，可与 UKCA 并用、也可替代 UKCA（依据 The Product Safety and Metrology (Amendment) Regulations 2024）',
      '所以有两条合规路径可选：按 UKCA 做，或按 CE 做',
      '制造商要在产品上标自己的名称或商标与地址，并存留技术文件（含符合性声明 DoC）',
    ],
    since: null,
    consequence: '标识与技术文件不齐，地方贸易标准部门可以要求下架',
    confidence: 'official',
    caveat:
      '**别以为脱欧就必须换 UKCA** —— CE 目前仍被承认，商家可以自行选择用哪套合规流程。具体品类按英国当期产品标识表核对',
  },
  {
    id: 'uk-authorised-rep',
    region: 'UK',
    name: '英国授权代表',
    appliesTo: '适用法规要求指定时的部分品类',
    what: ['授权代表必须是**在英国境内设立**的主体', '是否必须指定取决于该品类适用的法规：有的必选，有的可选'],
    since: null,
    consequence: '法规要求而没指定，属不合规',
    confidence: 'official',
    caveat: '制造商把任务委托出去，**最终责任仍在制造商**；授权代表不能被要求承担"产品设计制造合规"本身',
  },
  {
    id: 'uk-scope',
    region: 'UK',
    name: 'UKCA 不覆盖的地方',
    appliesTo: '皇家属地（根西 / 泽西 / 马恩岛）、英国海外领地；北爱尔兰走另一套',
    what: ['UKCA 在皇家属地与英国海外领地**不适用**', '北爱尔兰用 CE 或 CE + UKNI，用另一套规则'],
    since: null,
    consequence: '把大不列颠的结论套到这些市场会错',
    confidence: 'official',
    requirement: false,
  },
  // ------------------------------------------------------------------ 日本
  {
    id: 'jp-pse',
    region: 'JP',
    name: 'PSE（電気用品安全法）',
    appliesTo: '電気用品共 457 品目',
    what: [
      '分两类：**特定電気用品 116 品目**（菱形 PSE，需第三方适合性检查）与**特定以外 341 品目**（圆形 PSE，自我声明）',
      '制造 / 进口事业者要向经产省**届出**、做适合性检查、保存记录',
      '特定例：AC 适配器那类直流电源装置、延长线组、保险丝、观赏鱼加热器、潜水泵',
      '非特定例：电视接收机、空调、冰箱、洗衣机、吸尘器、电风扇',
    ],
    since: null,
    consequence: '没有 PSE 标识的电气用品不得销售',
    confidence: 'official',
    caveat: '**菱形还是圆形取决于品目**，跟产品大小、价格无关；先查品目表再决定要不要找第三方认证机构',
  },
  {
    id: 'jp-giteki',
    region: 'JP',
    name: '技適（電波法）',
    appliesTo: '带无线功能的设备（Wi-Fi / 蓝牙等特定無線設備）',
    what: [
      '需取得技術基準適合証明等，并在产品上标注技適マーク（标识有尺寸要求，直径 3mm 以上）',
      '总务省每年抽查市场流通的无线设备，发现不合格会要求制造 / 销售方回收',
    ],
    since: null,
    consequence: '**使用**没有技適マーク的无线设备本身就可能构成电波法违反',
    confidence: 'official',
    caveat: '电商渠道常见"无法确认技適マーク"的情况；认的是产品上的标识，不是供应商的口头承诺',
  },
  // ------------------------------------------------------------------ 澳洲
  {
    id: 'au-rcm',
    region: 'AU',
    name: 'RCM + 责任供应商（Responsible Supplier）',
    appliesTo: '受 ACMA 标识公告约束的电气 / 电子与无线设备',
    what: [
      '要在 **EESS 注册数据库**登记为 Responsible Supplier，才有资格打 RCM',
      'Responsible Supplier 必须是**澳洲本地法律实体、持有 ABN**（新西兰对应 IRD / NZBN）',
      'ACMA 框架下的「代理（Agent）」**不能**注册为 EESS 的 Responsible Supplier',
      '电气安全按各州法规（EESS），EMC 与无线按 ACMA 框架；两者都落到同一个责任供应商身上',
    ],
    since: null,
    consequence: '没有本地责任供应商就打不了 RCM，产品不能合法供应',
    confidence: 'official',
    caveat: '海外工厂**不能自己署名**：通常委托澳洲进口商，或自己设本地子公司',
  },
]);

/** 有硬线（official 且是真正的合规要求）规则的地区——只有这些能在结论里当"硬线"用 */
export const VERIFIED_REGIONS = Object.freeze([
  ...new Set(NON_US_RULES.filter((r) => r.confidence === 'official' && r.requirement !== false).map((r) => r.region)),
]);

/**
 * 按销售站点给合规提示。
 * **只有 official 的条目能写成"必须"**；unverified 的只能写"存在这套制度，具体未核实"。
 *
 * @param {{sites?:string[]}} p 站点点位，如 ['DE','FR','UK','JP','AU']
 */
export function nonUsChecks({sites = []} = {}) {
  const regionOf = (s) => {
    const u = String(s).toUpperCase();
    if (['DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'PL', 'SE', 'IE', 'AT', 'EU'].includes(u)) return 'EU';
    if (['UK', 'GB'].includes(u)) return 'UK';
    if (u === 'JP') return 'JP';
    if (u === 'AU') return 'AU';
    return null;
  };
  const regions = [...new Set(sites.map(regionOf).filter(Boolean))];
  const hard = [];
  const soft = [];
  const unknown = [];
  const info = [];
  for (const region of regions) {
    for (const r of NON_US_RULES.filter((x) => x.region === region)) {
      const row = {
        id: r.id,
        name: r.name,
        region: r.region,
        what: r.what,
        consequence: r.consequence,
        caveat: r.caveat ?? null,
      };
      // requirement:false 的是"关于这个市场的官方事实"，不是"必须做的合规项"——
      // 混进 hard 会让人以为"英国要办 5 件事"
      if (r.requirement === false) info.push(row);
      else if (r.confidence === 'official') hard.push(row);
      else if (r.confidence === 'documented') soft.push(row);
      else unknown.push(row);
    }
  }
  const unmapped = sites.filter((s) => !regionOf(s));
  return {
    regions,
    hard,
    soft,
    info,
    unknown,
    unmapped,
    note:
      regions.length === 0
        ? '给的都是没建规则的国家/地区：本文件只覆盖 EU / UK / JP / AU'
        : `已核实为硬线的地区：${VERIFIED_REGIONS.join(' / ')}；没核实的会单列并写明"本次未核实"，不许套别的地区的结论`,
  };
}

/** 渲染成报告段落 */
export function renderNonUsNotes({sites = []} = {}) {
  const c = nonUsChecks({sites});
  const L = [];
  for (const r of c.hard) {
    L.push(`- **${r.name}（${r.region}，硬线）**：${r.what.join('；')}`);
    if (r.consequence) L.push(`  - 不做的后果：${r.consequence}`);
    if (r.caveat) L.push(`  - 注意：${r.caveat}`);
  }
  for (const r of c.soft) {
    L.push(`- ${r.name}（${r.region}）：${r.what?.join('；') ?? ''}${r.caveat ? `｜注意：${r.caveat}` : ''}`);
  }
  for (const r of c.unknown) {
    L.push(`- ${r.name}（${r.region}）：**本次未核实具体清单**，只确认制度存在——要用请查官方页，别套别的地区结论`);
  }
  for (const r of c.info) {
    L.push(`- ${r.name}（${r.region}）：${r.what?.join('；') ?? ''}${r.caveat ? `｜${r.caveat}` : ''}`);
  }
  if (c.unmapped.length) L.push(`- 这些站点本文件没建规则：${c.unmapped.join('、')}（别当成"不需要合规"）`);
  L.push('- 口径：合规是成本项不是禁区；本文件只覆盖 EU / UK / JP / AU，美国站在 certification-matrix.mjs');
  return L;
}

/** 自检：置信度合法、不挂出处字段、unverified 不许出现在硬线里 */
export function nonUsAudit() {
  const problems = [];
  // id 去重：2026-11-27 补核英国时把 uk-note 写了两遍，渲染里同一行出现两次。
  // 这种错不会报错，只会让报告看起来像复读机——所以在自检里卡住。
  const seen = new Set();
  for (const r of NON_US_RULES) {
    if (seen.has(r.id)) problems.push(`id 重复：${r.id}`);
    seen.add(r.id);
  }
  for (const r of NON_US_RULES) {
    if (!['official', 'documented', 'unverified'].includes(r.confidence)) problems.push(`${r.id} 置信度不合法`);
    if (r.source !== undefined) problems.push(`${r.id} 不该再挂 source 字段（出处已移除）`);
    if (r.confidence === 'unverified' && !r.caveat) problems.push(`${r.id} 未核实却没写"要去哪查"`);
    if (!r.consequence) problems.push(`${r.id} 没写不做会怎样`);
  }
  return {
    ok: problems.length === 0,
    problems,
    asOf: NON_US_AS_OF,
    count: NON_US_RULES.length,
    verifiedRegions: VERIFIED_REGIONS,
  };
}
