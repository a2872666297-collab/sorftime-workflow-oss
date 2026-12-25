// @ts-check
// runtime/reviewer.mjs — 独立确定性审核员（Review 层：只判不改）
//
// 原则：
//   1. 与生成逻辑隔离：不参与产出、不为上游辩护、绝不悄悄修改原报告；
//   2. 逐条核查确定性规则：结论与数据自洽、缺数诚实性、轨迹与账面一致、零敏感信息/渲染故障；
//   3. 严格区分阻断性缺陷（blockingIssues）与非阻断建议（nonBlockingIssues）。
import {recordEvent} from './trace.mjs';

// 2026-12-09 修误报：沃尔玛商品图 URL 的 SE0 文件名里出现 "...Desk-Fo" + "sk-<哈希>.jpeg"，
// 大小写敏感（2026-12-10 修）：HTTP 认证方案是 Bearer/Basic 大写。原来带 /i，"basic questions on Reddit"
// 会被当成 Basic Base64 凭据——真跑把一份正常报告判成"疑似未脱敏密钥"（阻断级），纯误报。
// 密钥不会粘在单词后面，前面必须是行首/空白/引号/冒号这类边界。
const SECRET_LEAK_RE =
  /(\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|(?<![A-Za-z0-9])Basic\s+[A-Za-z0-9+/=]{8,}|(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|Authorization["']?\s*[:=]\s*["']?Bearer\s+)/;
const RENDER_GLITCH_RE = /(\[object Object\]|\bundefined\b|\$NaN\b|\bNaN%)/;
const EXTERNAL_CITATION_LEAK_RE = /(?:出处|参考来源|数据来源)\s*[:：]\s*https?:\/\//i;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * @typedef {Object} ReviewResult
 * @property {'pass'|'fail'|'uncertain'} verdict
 * @property {number} score
 * @property {Array<{id:string, message:string, evidence?:string}>} blockingIssues
 * @property {Array<{id:string, message:string, evidence?:string}>} nonBlockingIssues
 * @property {string[]} evidenceChecked
 * @property {'accept'|'revise'|'human_review'} recommendedNextStep
 */

/**
 * 独立审核一次工作流产出（只读，不修改入参）。
 *
 * @param {{kind?:'select'|'dive'|'stage'|'route', report?:object|null, markdown?:string|null, trace?:object|null, acceptanceCriteria?:Array<{id:string, label?:string, check:(ctx:object)=>{ok:boolean, blocking?:boolean, message?:string, evidence?:any}}>}} [input]
 * @returns {ReviewResult}
 */
export function reviewArtifact({
  kind = 'select',
  report = null,
  markdown = null,
  trace = null,
  acceptanceCriteria = [],
} = {}) {
  const blockingIssues = [];
  const nonBlockingIssues = [];
  const evidenceChecked = [];
  let totalChecks = 0;
  let passedChecks = 0;

  const check = (id, ok, message, {blocking = true, evidence = null} = {}) => {
    totalChecks += 1;
    evidenceChecked.push(id);
    if (ok) {
      passedChecks += 1;
      return;
    }
    const item = {id, message, ...(evidence ? {evidence: String(evidence)} : {})};
    if (blocking) blockingIssues.push(item);
    else nonBlockingIssues.push(item);
  };

  if (!report || typeof report !== 'object') {
    blockingIssues.push({id: 'report-missing', message: '待审核报告为空或非对象'});
    /** @type {ReviewResult} */
    const out = {
      verdict: 'fail',
      score: 0,
      blockingIssues,
      nonBlockingIssues,
      evidenceChecked: ['report-missing'],
      recommendedNextStep: 'revise',
    };
    recordEvent('evaluation_completed', {
      reviewer: 'independent',
      kind,
      verdict: out.verdict,
      score: out.score,
      blocking: 1,
    });
    return out;
  }

  // 1) 通用：脱敏与防泄露检查
  let serialized;
  try {
    serialized = JSON.stringify(report);
  } catch {
    serialized = '';
  }
  const combinedText = `${serialized}\n${markdown ?? ''}`;
  check('no-leaked-secrets', !SECRET_LEAK_RE.test(combinedText), '报告或正文疑似包含未脱敏密钥/令牌', {blocking: true});

  // 2) 通用：无外部出处链接泄露
  check(
    'no-external-citation-links',
    !EXTERNAL_CITATION_LEAK_RE.test(markdown ?? ''),
    '报告正文中出现外部出处链接，违反资料本体规范',
    {blocking: true},
  );

  // 3) 通用：Markdown 渲染完整性检查
  if (typeof markdown === 'string' && markdown.length > 0) {
    const glitch = markdown.match(RENDER_GLITCH_RE);
    check('no-render-glitches', !glitch, `报告正文包含渲染异常字样：${glitch?.[0] ?? ''}`, {
      blocking: true,
      evidence: glitch?.[0],
    });
  }

  // 4) 通用：轨迹与账面核对
  if (trace && typeof trace === 'object') {
    const reportedCalls = num(report?.meta?.callsUsed ?? report?.calls);
    const traceCalls = num(trace.toolCalls);
    if (reportedCalls !== null && traceCalls !== null) {
      check(
        'trace-calls-consistent',
        !(reportedCalls === 0 && traceCalls > 0),
        `账面声称调用 0 次，但追踪记录实际发起了 ${traceCalls} 次外部工具调用`,
        {blocking: true, evidence: `reported=${reportedCalls}, trace=${traceCalls}`},
      );
    }
    const disallowed = (trace.byEvent?.tool_validated_blocked ?? 0) > 0 || trace.stopReason === 'action_not_allowed';
    check('trace-no-disallowed-action', !disallowed, '追踪记录中存在越权动作拦截，禁止直接放行结论', {blocking: true});
    if (trace.status === 'failed' || trace.status === 'escalated') {
      nonBlockingIssues.push({
        id: 'trace-non-complete-status',
        message: `运行轨迹终态为 ${trace.status}（原因：${trace.stopReason ?? '未记录'}），结论需人工复核`,
      });
    }
  }

  // 5) 专项确定性规则
  if (kind === 'select') {
    const picklist = Array.isArray(report.picklist) ? report.picklist : [];
    const passed = Array.isArray(report.passed) ? report.passed : [];
    const badViable = [...picklist, ...passed].filter((x) => {
      if (x?.verdict !== '可做') return false;
      const pendingLen = Array.isArray(x?.pending) ? x.pending.length : 0;
      const margin = num(x?.econ?.marginPct);
      const gross = num(x?.econ?.grossProfit);
      return pendingLen > 0 || (margin !== null && margin <= 0) || (gross !== null && gross <= 0);
    });
    check(
      'select-viable-consistency',
      badViable.length === 0,
      `存在 ${badViable.length} 条标为「可做」但仍有待核项或毛利 ≤0 的自相矛盾记录`,
      {
        blocking: true,
        evidence: badViable
          .map((x) => x.id ?? x.row?.id)
          .filter(Boolean)
          .slice(0, 5)
          .join(', '),
      },
    );

    const completion = report.meta?.completion;
    const hitCap = completion?.status === 'partial';
    if (hitCap && typeof markdown === 'string') {
      const mentionsPartial = /截断|上限|没跑完|未跑完|partial/i.test(markdown);
      check('select-partial-honesty', mentionsPartial, '本轮触发调用上限/未跑完，但正文未明确告知截断状态', {
        blocking: true,
      });
    }

    const want = num(report.meta?.settings?.want);
    if (want !== null && want > 0 && picklist.length < want && typeof markdown === 'string') {
      const mentionsGap = /缺口|不够|只出|不足|上限|截断/.test(markdown);
      check(
        'select-want-gap-disclosed',
        mentionsGap,
        `卖家要求 ${want} 个但只出 ${picklist.length} 个，正文未明示缺口`,
        {blocking: false},
      );
    }
  } else if (kind === 'dive') {
    const d = report.dossier ?? report;
    const checks = Array.isArray(d?.checks) ? d.checks : [];
    const failedChecks = checks.filter((c) => c?.status === 'fail');
    const unknownChecks = checks.filter((c) => c?.status === 'unknown');
    if (d?.gate === 'pass') {
      check(
        'dive-gate-vs-checks',
        failedChecks.length === 0 && unknownChecks.length === 0,
        `档案 gate=pass，但仍有 ${failedChecks.length} 项 fail / ${unknownChecks.length} 项 unknown`,
        {blocking: true, evidence: [...failedChecks, ...unknownChecks].map((c) => c.id).join(', ')},
      );
      check(
        'dive-missing-honesty',
        !(d?.ok === false && Array.isArray(d?.missing) && d.missing.length > 0),
        `档案缺关键成本项（${(d?.missing ?? []).join('、')}），不得判 pass`,
        {blocking: true},
      );
      const netAfterAd = num(d?.totals?.netProfitAfterAd);
      check(
        'dive-net-profit-positive',
        netAfterAd === null || netAfterAd > 0,
        `扣广告净利为 ${netAfterAd}（≤0），不得判 pass`,
        {blocking: true},
      );
      const seasonLevel = d?.demand?.seasonality?.level ?? null;
      check('dive-pulse-not-pass', seasonLevel !== 'pulse', '单品被识别为强旺季脉冲品（pulse），不得直接判 pass', {
        blocking: true,
      });
    } else {
      evidenceChecked.push('dive-gate-conservative');
    }
  } else if (kind === 'stage') {
    const counts = report.counts ?? {};
    const allUnknown = num(counts.pass) === 0 && num(counts.fail) === 0 && (num(counts.unknown) ?? 0) > 0;
    if (allUnknown) {
      check(
        'stage-all-unknown-honesty',
        /判不了|数据不够|待核/.test(String(report.label ?? '')) && report.verdict !== 'pass',
        `全部判据线均未采到（unknown=${counts.unknown}），却给出结论「${report.label ?? report.verdict}」`,
        {blocking: true},
      );
    }
    const vetoFails = (report.lines ?? []).filter(
      (l) => l?.status === 'fail' && (l?.level === 'veto' || l?.kind === 'veto'),
    );
    if (vetoFails.length > 0) {
      check('stage-veto-blocks-pass', report.verdict !== 'pass', `命中 ${vetoFails.length} 条否决线，结论不得为 pass`, {
        blocking: true,
        evidence: vetoFails.map((l) => l.label ?? l.key).join(', '),
      });
    }
  } else if (kind === 'route') {
    if (report.status === 'waiting_approval') {
      check(
        'route-approval-has-payload',
        Boolean(report.state?.pendingApproval),
        'status=waiting_approval 但缺少 pendingApproval 审批单',
        {blocking: true},
      );
    }
  }

  // 6) 调用方追加的自定义验收标准
  for (const crit of Array.isArray(acceptanceCriteria) ? acceptanceCriteria : []) {
    if (!crit || typeof crit.check !== 'function') continue;
    const res = crit.check({kind, report, markdown, trace});
    check(crit.id ?? 'custom', Boolean(res?.ok), res?.message ?? `${crit.label ?? crit.id} 未通过`, {
      blocking: res?.blocking !== false,
      evidence: res?.evidence ?? null,
    });
  }

  const score = totalChecks > 0 ? Math.round((passedChecks / totalChecks) * 1000) / 1000 : 1;
  const verdict = blockingIssues.length > 0 ? 'fail' : nonBlockingIssues.length > 0 ? 'uncertain' : 'pass';
  const recommendedNextStep = verdict === 'fail' ? 'revise' : verdict === 'uncertain' ? 'human_review' : 'accept';

  /** @type {ReviewResult} */
  const result = {
    verdict,
    score,
    blockingIssues,
    nonBlockingIssues,
    evidenceChecked,
    recommendedNextStep,
  };
  recordEvent('evaluation_completed', {
    reviewer: 'independent',
    kind,
    verdict,
    score,
    blockingCount: blockingIssues.length,
    nonBlockingCount: nonBlockingIssues.length,
  });
  return result;
}
