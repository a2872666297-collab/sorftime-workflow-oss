// patent-legal-fields.mjs — 专利法律状态字段映射与状态词表（从 patent-legal.mjs 拆出）

// ─────────────────────────────────────────────────────────────────────────────
// 字段映射：patent_request 的详情字段（按工具清单：专利类型 / 法律状态 / 权利人 /
// 申请·公开·授权日 / 预估到期日）。真实回包结构没拿到（工具报错），所以做宽匹配：
// snake_case、camelCase、几个常见别名都认；认不出就是 null，不猜。
// ─────────────────────────────────────────────────────────────────────────────
export const TYPE_FIELDS = ['patent_type', 'patentType', 'type', 'patent_kind', 'patentKind'];
export const STATUS_FIELDS = [
  'legal_status',
  'legalStatus',
  'status',
  'law_status',
  'lawStatus',
  'legal_state',
  'legalState',
];
export const OWNER_FIELDS = [
  'applicant',
  'assignee',
  'patentee',
  'owner',
  'applicants',
  'current_assignee',
  'currentAssignee',
];
export const APPLICATION_FIELDS = [
  'application_date',
  'applicationDate',
  'apply_date',
  'applyDate',
  'filing_date',
  'filingDate',
];
export const PRIORITY_FIELDS = ['priority_date', 'priorityDate', 'earliest_priority_date', 'earliestPriorityDate'];
export const PUBLICATION_FIELDS = ['publication_date', 'publicationDate', 'publish_date', 'publishDate', 'public_date'];
export const GRANT_FIELDS = ['grant_date', 'grantDate', 'granted_date', 'grantedDate', 'issue_date', 'issueDate'];
export const EXPIRY_FIELDS = [
  'estimated_expiration_date',
  'estimatedExpirationDate',
  'estimated_expiry_date',
  'estimatedExpiryDate',
  'expiry_date',
  'expiryDate',
  'expire_date',
  'expireDate',
  'expiration_date',
  'expirationDate',
  'expected_expiration_date',
  'expectedExpirationDate',
  'valid_until',
  'validUntil',
  'lapse_date',
];
// 状态文字匹配。顺序敏感：先认"未确认"，再认"审中"，再认"过期"，最后才认"有效"；
// 认不出的一律 unknown —— 认不出不等于没问题。
export const UNCONFIRMED_WORDS = /(unconfirm|unknown|无数据|未知|待确认|未核|未确认|not available|n\/a)/i;
export const PENDING_WORDS = /(pending|审查中|审中|实审|申请中)/i;
export const EXPIRED_WORDS = /(expir|失效|过期|届满|终止|未缴年费|lapsed|abandoned|invalid)/i;
export const ACTIVE_WORDS =
  /^(active|effective|granted|in[- ]?force|valid|enforceable|有效|维持有效|授权|在权|有效专利)$/i;
/** 把 ip-check 的桶名（blocking/undetermined）也接过来，方便两套命中对象混用 */
export const BUCKET_ALIASES = Object.freeze({
  active: 'active',
  blocking: 'active',
  effective: 'active',
  expired: 'expired',
  unknown: 'unknown',
  undetermined: 'unknown',
  unconfirmed: 'unknown',
  pending: 'unknown',
  unqueried: 'unknown',
});
