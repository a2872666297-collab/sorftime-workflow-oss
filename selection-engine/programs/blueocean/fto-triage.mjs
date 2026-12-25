// fto-triage.mjs — 蓝海合格候选的 FTO triage 底稿（2026-12-18 固化进工作流）
//
// 方法：skills/amazon-ip-review/SKILL.md（本地红线）+ references/method.md
//       + references/upstream/.../fto-triage/SKILL.md + clearance/SKILL.md。
// 只读候选已取证据，不额外调用接口、不花积分。
// 红线：这不是 FTO 法律意见，不写"不侵权/安全/已清权"；缺的证据写进缺口与待律师问题清单。
// 外观设计 D 专利不进实用专利 claim chart，另按整体视觉比对照列。

export {FTO_DISCLAIMER} from './fto-triage-facts.mjs';
export {buildFtoTriage} from './fto-triage-build.mjs';
export {renderFtoTriageMarkdown, writeFtoTriage} from './fto-triage-render.mjs';
