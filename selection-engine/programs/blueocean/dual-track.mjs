// dual-track.mjs — 商业线与 IP 线的合并决策（2026-12-11 第十五阶段 PR-B）
// 合并只做矩阵判断，不把两条线的数字混在一起；商业不合格不消耗 IP 预算。
import {workflowStatusOf} from './patent-investigate.mjs';

/**
 * @param {{commercial?:'pass'|'fail'|'unknown', ip?:{evidenceStatus?:string, aiReviewStatus?:string, riskLevel?:string}, supply?:'ok'|'pending'|'missing'}} input
 */
export function decide({commercial = 'unknown', ip = {}, supply = 'ok'} = {}) {
  const evidence = ip.evidenceStatus ?? 'missing';
  const ai = ip.aiReviewStatus ?? 'not_started';
  let workflow = workflowStatusOf({commercial, evidence, ai});
  // 货源单独一轴：账和 IP 都过、只有 1688 库存/报价没确认时，不叫 ready，也不叫失败
  if (supply === 'pending' && (workflow === 'ready' || workflow === 'ready_ip_open')) {
    workflow = 'ready_supply_pending';
  }
  const disclaimers = [];
  let recommendation;
  switch (workflow) {
    case 'blocked':
      recommendation = commercial === 'fail' ? '商业不合格，不做' : 'IP 高风险，暂停';
      break;
    case 'legal_review':
      recommendation = '需专业法律意见；不进候选';
      break;
    case 'insufficient_evidence':
      recommendation = '证据不足，继续自动补证；补不到再升级';
      break;
    case 'ip_review':
      recommendation = 'IP 调查未完成，继续补证';
      break;
    case 'commercial_review':
      recommendation = '先补商业数据，不急着买专利详情';
      break;
    case 'ready_supply_pending':
      recommendation = '账和 IP 都过，货源/库存待确认：下单前必须问供应商，不直接算可做';
      disclaimers.push('库存/报价来自 1688 单次快照，可能换供应商或显示 0；必须人工确认');
      break;
    case 'ready':
      recommendation = '可进入候选';
      disclaimers.push('AI 低风险是选品调查结论，不是法律上的不侵权证明');
      break;
    case 'ready_ip_open':
      recommendation = '可做非法律商业分析；不得无保留推荐拿货';
      disclaimers.push('IP 仍有未解决问题，报告必须明示');
      break;
    default:
      recommendation = '待定';
  }
  return {workflow, recommendation, disclaimers, commercial, evidence, ai, supply};
}
