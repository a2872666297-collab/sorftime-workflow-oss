// PR-B：三维状态、外观/发明分流、视觉接口、双轨决策的纯函数测试
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  legalGroupOf,
  evidenceStatusOf,
  aiReviewStatusOf,
  workflowStatusOf,
  investigationPlan,
  designLevelFromVision,
} from '../programs/blueocean/patent-investigate.mjs';
import {decide} from '../programs/blueocean/dual-track.mjs';
import {visionAvailable, visionCompare, VISION_ENDPOINT, VISION_MODEL} from '../programs/blueocean/vision.mjs';
import {splitClaims, claimFeatures, featureOverlap} from '../programs/blueocean/claims.mjs';

test('法律状态细分：授权/审中/过期/放弃/未知', () => {
  assert.equal(legalGroupOf(2), 'granted_in_force');
  assert.equal(legalGroupOf(3), 'pending');
  assert.equal(legalGroupOf(1), 'expired');
  assert.equal(legalGroupOf('Abandoned'), 'abandoned');
  assert.equal(legalGroupOf(6), 'unknown');
  assert.equal(legalGroupOf(null), 'unknown');
});

test('证据完整性：缺关键词/缺图/缺附图/缺权利要求 → partial/missing', () => {
  assert.equal(evidenceStatusOf({}), 'missing');
  assert.equal(evidenceStatusOf({keyword: {attempted: true, available: false}}), 'missing');
  assert.equal(evidenceStatusOf({keyword: {attempted: true, available: true}, image: {attempted: false}}), 'partial');
  assert.equal(
    evidenceStatusOf({
      keyword: {attempted: true, available: true},
      image: {attempted: true, available: true, visionAvailable: false},
      patents: [{type: 'design', statusRaw: 2, figures: ['x']}],
    }),
    'partial',
    '没有视觉模型不能当完整',
  );
  assert.equal(
    evidenceStatusOf({
      keyword: {attempted: true, available: true},
      image: {attempted: true, available: true, visionAvailable: true},
      patents: [{type: 'design', statusRaw: 2, figures: ['x']}],
    }),
    'complete',
  );
  assert.equal(
    evidenceStatusOf({
      keyword: {attempted: true, available: true},
      image: {attempted: true, available: true, visionAvailable: true},
      patents: [{type: 'utility', statusRaw: 2, claimsText: null}],
    }),
    'partial',
  );
});

test('AI 状态：A→high、B/无视觉→uncertain、C→low、发明缺权利要求→uncertain、法律问题→escalation', () => {
  assert.equal(aiReviewStatusOf({design: [{level: 'A'}], visionAvailable: true}), 'high_risk');
  assert.equal(aiReviewStatusOf({design: [{level: 'B'}], visionAvailable: true}), 'uncertain');
  assert.equal(
    aiReviewStatusOf({design: [{level: 'C'}], visionAvailable: true}),
    'uncertain',
    'C 只排除命中，不直接给 low',
  );
  assert.equal(
    aiReviewStatusOf({design: [{level: 'C'}], visionAvailable: true, independentReview: true}),
    'low_risk',
    '独立复核确认后才降级',
  );
  assert.equal(aiReviewStatusOf({design: [{level: 'C'}], visionAvailable: false}), 'uncertain', '没视觉不能判低');
  assert.equal(aiReviewStatusOf({utility: [{claimsAnalyzed: false}], visionAvailable: true}), 'uncertain');
  assert.equal(
    aiReviewStatusOf({utility: [{claimsAnalyzed: true, legalIssue: true}], visionAvailable: true}),
    'legal_escalation',
  );
});

test('流程矩阵：商业 fail → blocked；证据缺 → insufficient；pass+low → ready；pass+uncertain → ready_ip_open', () => {
  assert.equal(workflowStatusOf({commercial: 'fail', evidence: 'complete', ai: 'low_risk'}), 'blocked');
  assert.equal(workflowStatusOf({commercial: 'pass', evidence: 'missing', ai: 'low_risk'}), 'insufficient_evidence');
  assert.equal(workflowStatusOf({commercial: 'pass', evidence: 'complete', ai: 'low_risk'}), 'ready');
  assert.equal(workflowStatusOf({commercial: 'pass', evidence: 'complete', ai: 'uncertain'}), 'ready_ip_open');
  assert.equal(workflowStatusOf({commercial: 'pass', evidence: 'complete', ai: 'high_risk'}), 'blocked');
  assert.equal(workflowStatusOf({commercial: 'pass', evidence: 'complete', ai: 'legal_escalation'}), 'legal_review');
});

test('调查计划：商业不合格直接停，不花专利钱', () => {
  const plan = investigationPlan({commercial: 'fail'});
  assert.deepEqual(plan.steps, [{step: 'stop', cost: 0}]);
});

test('视觉接口：没配模型时 available=false，不伪造结论', async () => {
  // 显式给空端点/空模型（2026-12-23）：vision.mjs 的默认值在模块加载时读 process.env，
  // 本机若配了 SORFTIME_VISION_* 就会走成"有模型"，这条断言会红、还可能真往外发请求。
  assert.equal(visionAvailable({endpoint: null, model: null}), false);
  const r = await visionCompare({productImage: 'a', patentFigure: 'b', endpoint: null, model: null});
  assert.equal(r.available, false);
  assert.match(r.reason, /视觉模型/);
  // 显式传空会绕开默认参数，所以这里补一条"默认值接线没坏"的断言（2026-12-23 复评）：
  // 本机配没配都能算，不依赖环境，也不会发请求。
  assert.equal(visionAvailable(), Boolean(VISION_MODEL && VISION_ENDPOINT));
  // 注入假端点：真的接收图片、返回结构化结果；没有模型时绝不走这条路
  const fake = async (url, opts) => {
    const body = JSON.parse(opts.body);
    assert.deepEqual(body.images, ['a', 'b']);
    return {
      ok: true,
      json: async () => ({
        response: JSON.stringify({
          similarity: 80,
          confidence: 0.8,
          sharedFeatures: ['round base'],
          differences: ['color'],
          costUsd: 0.002,
        }),
      }),
    };
  };
  const ok = await visionCompare({
    productImage: 'a',
    patentFigure: 'b',
    fetchImpl: fake,
    endpoint: 'http://x',
    model: 'vision-test',
  });
  assert.equal(ok.available, true);
  assert.equal(ok.similarity, 80);
  assert.equal(ok.model, 'vision-test');
  assert.equal(ok.costUsd, 0.002);
  // 反方模式走不同提示词
  const adv = await visionCompare({
    productImage: 'a',
    patentFigure: 'b',
    fetchImpl: fake,
    endpoint: 'http://x',
    model: 'vision-test',
    adversarial: true,
  });
  assert.equal(adv.mode, 'adversarial');
});

test('视觉结果分型：≥75 且高置信 → A；≥55 → B；其余 C；缺分数 → null', () => {
  assert.equal(designLevelFromVision({similarity: 80, confidence: 0.8}), 'A');
  assert.equal(designLevelFromVision({similarity: 80, confidence: 0.3}), 'B');
  assert.equal(designLevelFromVision({similarity: 60, confidence: 0.9}), 'B');
  assert.equal(designLevelFromVision({similarity: 40, confidence: 0.9}), 'C');
  assert.equal(designLevelFromVision({}), null);
});

test('权利要求拆分与特征对照（纯文本，不冒充法律结论）', () => {
  const text = `What is claimed is:
1. A coffee tamper; a stainless steel base.
2. The tamper of claim 1, wherein the base is stainless steel.`;
  const claims = splitClaims(text);
  assert.ok(claims.length >= 1);
  assert.ok(claimFeatures(claims[0]).length >= 2);
  const r = featureOverlap({claim: claims[0], productFeatures: ['coffee tamper', 'stainless steel base', '58 mm']});
  assert.ok(r.matched.length >= 1);
  assert.equal(typeof r.overlap, 'number');
});

test('双轨决策：商业不合格不碰 IP；pass+low 带免责声明；pass+uncertain 不做无保留推荐', () => {
  assert.equal(
    decide({commercial: 'fail', ip: {evidenceStatus: 'complete', aiReviewStatus: 'low_risk'}}).workflow,
    'blocked',
  );
  const low = decide({commercial: 'pass', ip: {evidenceStatus: 'complete', aiReviewStatus: 'low_risk'}});
  assert.equal(low.workflow, 'ready');
  assert.ok(low.disclaimers.join().includes('不是法律'));
  assert.equal(
    decide({commercial: 'pass', ip: {evidenceStatus: 'complete', aiReviewStatus: 'uncertain'}}).workflow,
    'ready_ip_open',
  );
  assert.equal(
    decide({commercial: 'pass', ip: {evidenceStatus: 'missing', aiReviewStatus: 'not_started'}}).workflow,
    'insufficient_evidence',
  );
});

test('外观全 C 且独立复核确认：没有视觉模型也算 low（证据由复核文件补）', () => {
  assert.equal(aiReviewStatusOf({design: [{level: 'C'}], visionAvailable: false, independentReview: true}), 'low_risk');
  assert.equal(
    aiReviewStatusOf({design: [{level: 'C'}], visionAvailable: false, independentReview: false}),
    'uncertain',
  );
  assert.equal(
    aiReviewStatusOf({design: [{level: 'B'}], visionAvailable: false, independentReview: true}),
    'uncertain',
  );
});
