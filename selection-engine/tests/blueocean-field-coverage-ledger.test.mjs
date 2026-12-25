// blueocean-field-coverage-ledger.test.mjs — CLI 台账归属 / 报告口径 / 端点键（从 blueocean-field-coverage.test.mjs 拆出）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';
import {fakeSourceIndex, write} from './_blueocean-field-coverage-helpers.mjs';

offlineEnv();
const cliDocs = await import('../audit/blueocean-field-coverage/cli-docs.mjs');
const identity = await import('../audit/blueocean-field-coverage/identity.mjs');
const cliEvidence = await import('../audit/blueocean-field-coverage/cli-call-evidence.mjs');
const coverage = await import('../audit/blueocean-field-coverage.mjs');
const {scanBlueoceanCallSites} = await import('../audit/blueocean-field-coverage/sources.mjs');
const matrixHelpers = await import('../audit/blueocean-field-coverage/matrix-helpers.mjs');

test('CLI 台账按平台×端点配对归属：1688 调用不让 Amazon 变活跃，原生+守卫不重复计数', async () => {
  const platforms = new Map([
    ['ProductRequest', new Set(['amazon', 'ali1688'])],
    ['OnlyAmazonEp', new Set(['amazon'])],
  ]);
  const usRunIds = new Set(['run_latest', 'run_old']);
  const attr = cliEvidence.attributeCliLedger(
    [
      {
        at: '2026-12-23T20:00:00.001Z',
        runId: 'run_latest',
        tool: 'cli:ProductRequest',
        transport: 'cli',
        args: {},
        ms: 90,
      },
      {at: '2026-12-23T20:00:00.000Z', transport: 'cli', endpoint: 'ProductRequest', domain: 601, ms: 89, ok: true},
      {
        at: '2026-12-23T20:02:00.000Z',
        runId: 'run_latest',
        tool: 'cli:ProductRequest',
        transport: 'cli',
        args: {},
        ms: 40,
      },
      {
        at: '2026-12-23T20:04:00.000Z',
        runId: 'run_latest',
        tool: 'cli:OnlyAmazonEp',
        transport: 'cli',
        args: {},
        ms: 30,
      },
      {at: '2026-12-23T20:06:00.000Z', transport: 'cli', endpoint: 'ProductRequest', domain: 601, ms: 50, ok: true},
      {at: '2026-12-23T20:07:00.000Z', transport: 'cli', endpoint: 'ProductRequest', domain: 601, dryRun: true, ms: 1},
      {
        at: '2026-12-23T20:08:00.000Z',
        transport: 'cli',
        endpoint: 'ProductRequest',
        domain: 4,
        runId: 'run_latest',
        ms: 60,
      },
    ],
    {usRunIds, latestRunId: 'run_latest', cliEndpointPlatforms: platforms},
  );
  assert.equal(attr.latestCli['cli:ali1688:ProductRequest'], 1, '1688 配对调用只记 1 次且只记到 1688');
  assert.equal(attr.latestCli['cli:amazon:ProductRequest'] ?? 0, 0, '1688 或 GB 调用不得摊给 Amazon US 同名端点');
  assert.equal(attr.latestCli['cli:amazon@GB:ProductRequest'], 1, 'GB（domain=4）调用记到 GB 站点键而非 US 键');
  assert.equal(attr.cliStats.pairedRows, 1);
  assert.equal(attr.cliStats.platformUnknownLatest, 1, '缺 domain 的同名守卫行计入平台未定');
  assert.equal(attr.latestCli['cli:amazon:OnlyAmazonEp'], 1, '非同名端点无 domain 也可唯一归 Amazon');
  assert.equal(attr.cliStats.noRunIdRows, 1, '无 runId 可归属的原生行不计入蓝海轮');

  // 端到端：同轮台账只有 1688 ProductRequest（原生+守卫两行）+ 静态 cliCall(domain:601)，Amazon ProductRequest 必须 support='none' 且字段全 unintegrated
  const root = mkdtempSync(join(tmpdir(), 'bo-cli-support-iso-'));
  const resDir = join(root, 'cli-resources');
  try {
    write(
      root,
      'out/audit/tool-counts-2026-12-15.json',
      JSON.stringify({
        mcp: {total: 0, names: []},
        cli: {
          total: 2,
          rows: [
            {file: 'amazon-product-api', names: ['ProductRequest'], count: 1},
            {file: '1688-api', names: ['ProductRequest'], count: 1},
          ],
        },
      }),
    );
    write(
      resDir,
      '_endpoints-index.md',
      [
        '| File | Endpoints | Count |',
        '|------|-----------|-------|',
        '| [amazon-product-api.md](amazon-product-api.md) | `ProductRequest` | 1 |',
        '| [1688-api.md](1688-api.md) | `ProductRequest` | 1 |',
      ].join('\n'),
    );
    write(
      resDir,
      'amazon-product-api.md',
      [
        '### 1.1 Product Details (ProductRequest)',
        '- **Credits consumed**: 5',
        '- **Response data**:',
        '  - `Price`: Amazon价格',
        '',
      ].join('\n'),
    );
    write(
      resDir,
      '1688-api.md',
      [
        '### 4. Product Details (ProductRequest)',
        '- **Credits consumed**: 5',
        '- **Response data**:',
        '  - `Price`: 1688价格',
        '',
      ].join('\n'),
    );
    write(
      root,
      'demo_raw/2026-12-23/run-run_latest.jsonl',
      JSON.stringify({
        collectedAt: '2026-12-23T20:00:00.000Z',
        tool: 'cli:ProductRequest',
        domain: 601,
        args: {},
        response: {Code: 0, Data: {Price: '10.6'}},
      }) + '\n',
    );
    write(
      root,
      'out/audit/blueocean-attempts.jsonl',
      [
        JSON.stringify({at: '2026-12-23T19:59:00.000Z', runId: 'run_latest', site: 'US'}),
        JSON.stringify({at: '2026-12-23T20:20:00.000Z', runId: 'run_latest', site: 'US', qualified: 1}),
      ].join('\n') + '\n',
    );
    write(
      root,
      'out/blueocean/2026-12-23-US-test/blueocean.json',
      JSON.stringify({generatedAt: '2026-12-23T20:20:00.000Z', site: 'US'}),
    );
    write(
      root,
      'out/audit/call-ledger.jsonl',
      [
        JSON.stringify({
          at: '2026-12-23T20:00:00.001Z',
          runId: 'run_latest',
          tool: 'cli:ProductRequest',
          transport: 'cli',
          args: {},
          ms: 90,
        }),
        JSON.stringify({
          at: '2026-12-23T20:00:00.000Z',
          transport: 'cli',
          endpoint: 'ProductRequest',
          domain: 601,
          ms: 89,
          ok: true,
        }),
      ].join('\n') + '\n',
    );
    write(
      root,
      'selection-engine/programs/blueocean/stage4.mjs',
      "await cliCall('ProductRequest', {ProductId: '1'}, {domain: 601});\n",
    );

    const matrix = await coverage.buildCoverageMatrix({
      root,
      cliResourcesDir: resDir,
      includeSeries: false,
      strictEvidence: false,
      sourceIndex: fakeSourceIndex,
    });
    const amzEp = matrix.endpoints.find((e) => e.key === 'cli:amazon:ProductRequest');
    const aliEp = matrix.endpoints.find((e) => e.key === 'cli:ali1688:ProductRequest');
    assert.equal(aliEp.support, 'latest');
    assert.equal(aliEp.latestCalls, 1);
    assert.equal(
      amzEp.support,
      'none',
      '只调了 1688 ProductRequest，Amazon ProductRequest 不能标成最新轮/历史/条件可达',
    );
    assert.equal(amzEp.latestCalls, 0);
    const amzFields = matrix.fields.filter((f) => f.endpointKey === 'cli:amazon:ProductRequest');
    assert.ok(amzFields.length > 0);
    assert.ok(
      amzFields.every((f) => f.primaryRole === 'unintegrated'),
      '未接入端点字段必须判 unintegrated，不能按活跃字段判角色',
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('报告口径区分“有文档未展开”与“未解析到文档章节”，domain 反查与 CoinQuery 归属一致', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-doc-section-rep-'));
  const resDir = join(root, 'cli-resources');
  try {
    write(
      root,
      'out/audit/tool-counts-2026-12-15.json',
      JSON.stringify({
        mcp: {total: 0, names: []},
        cli: {
          total: 4,
          rows: [
            {file: 'amazon-product-api', names: ['ProductVariations', 'SellerDetail', 'ProductRequest'], count: 3},
            {file: '1688-api', names: ['ProductRequest'], count: 1},
            {file: 'shopee-api', names: ['ProductRequest', 'CoinQuery'], count: 2},
          ],
        },
      }),
    );
    write(
      resDir,
      '_endpoints-index.md',
      [
        '| File | Endpoints | Count |',
        '|------|-----------|-------|',
        '| [amazon-product-api.md](amazon-product-api.md) | `ProductVariations, SellerDetail, ProductRequest` | 3 |',
        '| [1688-api.md](1688-api.md) | `ProductRequest` | 1 |',
        '| [shopee-api.md](shopee-api.md) | `ProductRequest, CoinQuery` | 2 |',
      ].join('\n'),
    );
    write(
      resDir,
      'amazon-product-api.md',
      [
        '### 2.2 Product Variant Data (ProductVariations)',
        '- **Credits consumed**: 5',
        '- **Response data**:',
        '  - `Data`: Actually returns an Array (elements are objects).',
        '',
        '### 1.1 Product Details (ProductRequest)',
        '- **Credits consumed**: 5',
        '- **Response data**:',
        '  - `AsinSalesCount`: Amazon月销',
        '',
      ].join('\n'),
    );
    write(
      resDir,
      'shopee-api.md',
      [
        '#### 2.1 Product Details (ProductRequest)',
        '- **Credits consumed**: 5',
        '- **Response data**:',
        '  - `SalesCount`: Shopee月销',
        '',
      ].join('\n'),
    );

    const matrix = await coverage.buildCoverageMatrix({
      root,
      cliResourcesDir: resDir,
      includeSeries: false,
      strictEvidence: false,
      sourceIndex: fakeSourceIndex,
    });
    const pv = matrix.endpoints.find((e) => e.key === 'cli:amazon:ProductVariations');
    const sd = matrix.endpoints.find((e) => e.key === 'cli:amazon:SellerDetail');
    assert.equal(pv.fieldCount, 0);
    assert.equal(pv.hasDocSection, true, 'ProductVariations 有文档章节只是字段表在类型引用中');
    assert.deepEqual(pv.docFiles, ['amazon-product-api.md']);
    assert.equal(sd.fieldCount, 0);
    assert.equal(sd.hasDocSection, false);
    assert.equal(
      matrix.summary.endpoints.inScopeNoFields,
      matrix.summary.endpoints.inScopeNoFieldsWithDoc + matrix.summary.endpoints.inScopeNoFieldsNoDoc,
    );
    assert.ok(matrix.summary.endpoints.inScopeNoFieldsWithDoc >= 1);
    assert.ok(matrix.summary.endpoints.inScopeNoFieldsNoDoc >= 1);

    coverage.writeCoverageOutputs(matrix, {root, outJson: 'out/x.json', outMd: 'docs/x.md'});
    const md = readFileSync(join(root, 'docs/x.md'), 'utf8');
    assert.ok(!md.includes('既无有效回包、也无本地字段文档'), '不再把有文档章节的端点说成无文档');
    assert.ok(!md.includes('未接入且本机无字段样本/文档的端点'));
    const withDocLine = md.split('\n').find((l) => l.includes('有本地文档章节但未展开出字段的端点'));
    const noDocLine = md.split('\n').find((l) => l.includes('未接入、本地未解析到文档章节且字段未展开的端点'));
    assert.ok(withDocLine?.includes('cli:ProductVariations') && !withDocLine.includes('cli:SellerDetail'));
    assert.ok(noDocLine?.includes('cli:SellerDetail') && !noDocLine.includes('cli:ProductVariations'));
    const splitLine = md.split('\n').find((l) => l.startsWith('- 拆开看'));
    const listedSum = [...splitLine.matchAll(/\*\*(\d+)\*\*/g)].reduce((acc, m) => acc + Number(m[1]), 0);
    assert.equal(listedSum, matrix.summary.fields.noDirectDecision, '“拆开看”列出的数字加总等于上行其余字段总数');

    // domain 反查（CLI_DOMAINS：4=GB、201=Shopee VN）与 domain 缺失归 unknown、CoinQuery 统一 account
    const fixtureDocs = cliDocs.parseCliDocs([
      {
        file: 'amazon-product-api.md',
        text: '### Product Details (ProductRequest)\n- **Credits consumed**: 5\n- **Response data**:\n  - `AsinSalesCount`: Amazon月销\n',
      },
      {
        file: 'shopee-api.md',
        text: '### Product Details (ProductRequest)\n- **Credits consumed**: 5\n- **Response data**:\n  - `SalesCount`: Shopee月销\n',
      },
    ]);
    const {endpoints, endpointPlatformMap} = identity.buildEndpointUniverse({
      mcpNames: [],
      cliRows: [
        {file: 'amazon-product-api', names: ['ProductRequest'], count: 1},
        {file: '1688-api', names: ['ProductRequest'], count: 1},
        {file: 'shopee-api', names: ['ProductRequest', 'CoinQuery'], count: 2},
      ],
      cliDocs: fixtureDocs,
      observedRecords: [
        {tool: 'cli:ProductRequest', domain: 4},
        {tool: 'cli:ProductRequest', domain: 201},
        {tool: 'cli:ProductRequest', domain: null},
      ],
    });
    const gb = endpoints.get('cli:amazon@GB:ProductRequest');
    assert.ok(gb && gb.scope === 'other_blueocean_site' && gb.doc?.platform === 'amazon');
    const shopeeByDomain = endpoints.get('cli:shopee:ProductRequest');
    assert.ok(shopeeByDomain && shopeeByDomain.platform === 'shopee' && shopeeByDomain.doc?.platform === 'shopee');
    const unknownRec = {tool: 'cli:ProductRequest', domain: null};
    assert.equal(identity.recordEndpointKey(unknownRec, endpointPlatformMap, endpoints), 'cli:unknown:ProductRequest');
    assert.ok(endpoints.get('cli:unknown:ProductRequest'), 'domain 缺失的同名观测端点单独建 cli:unknown 身份');
    const unknownEp = identity.cliIdentityForRecord(unknownRec, endpointPlatformMap, fixtureDocs, endpoints);
    assert.equal(unknownEp.doc, null, 'domain 缺失的同名端点不借任何平台文档');
    assert.equal(endpoints.has('cli:shopee:CoinQuery'), false, 'CoinQuery 统一归 account，不按来源文件分裂');
    assert.equal(endpoints.get('cli:account:CoinQuery')?.scope, 'operational');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('recordEndpointKey 显式 domain 不走单候选回退：endpoints 未建站点键时也不污染 US 端点', () => {
  const cliRows = [
    {file: 'amazon-patent-api', names: ['PatentRequest'], count: 1},
    {file: 'amazon-product-api', names: ['ProductRequest'], count: 1},
    {file: '1688-api', names: ['ProductRequest'], count: 1},
  ];
  // 与真实 buildCoverageMatrix 一样不传 observedRecords，初始 endpoints 只有 US 的 cli:amazon:PatentRequest
  const docsMap = cliDocs.parseCliDocs([
    {
      file: 'amazon-patent-api.md',
      text: '### PatentRequest (PatentRequest)\n- **Credits consumed**: 150\n- **Response data**:\n  - `Title`: 标题\n',
    },
  ]);
  const {endpoints, endpointPlatformMap} = identity.buildEndpointUniverse({mcpNames: [], cliRows, cliDocs: docsMap});
  assert.ok(!endpoints.has('cli:amazon@GB:PatentRequest'));
  // 懒建其它平台键之前：PatentRequest 仅 amazon 平台候选，无 domain 归 amazon US；跨平台共享的 ProductRequest 归 unknown
  assert.equal(
    identity.recordEndpointKey({tool: 'cli:PatentRequest', domain: null}, endpointPlatformMap, endpoints),
    'cli:amazon:PatentRequest',
  );
  assert.equal(
    identity.recordEndpointKey({tool: 'cli:ProductRequest', domain: null}, endpointPlatformMap, endpoints),
    'cli:unknown:ProductRequest',
  );

  const recGb = {tool: 'cli:PatentRequest', domain: 4};
  const gbKey = identity.recordEndpointKey(recGb, endpointPlatformMap, endpoints);
  assert.equal(gbKey, 'cli:amazon@GB:PatentRequest', '显式 domain=4（GB）不得回退到唯一 US 键');
  const gbEns = matrixHelpers.ensureEndpoint(endpoints, endpointPlatformMap, docsMap, recGb);
  assert.equal(gbEns.key, 'cli:amazon@GB:PatentRequest');
  assert.equal(gbEns.ep.scope, 'other_blueocean_site');
  assert.equal(gbEns.ep.platform, 'amazon');

  const shopeeEns = matrixHelpers.ensureEndpoint(endpoints, endpointPlatformMap, docsMap, {
    tool: 'cli:PatentRequest',
    domain: 201,
  });
  assert.equal(shopeeEns.key, 'cli:shopee:PatentRequest');
  assert.equal(shopeeEns.ep.scope, 'out_of_scope');
  assert.equal(shopeeEns.ep.doc, null, 'Shopee 的 PatentRequest 不借用 Amazon 专利文档');

  const unkEns = matrixHelpers.ensureEndpoint(endpoints, endpointPlatformMap, docsMap, {
    tool: 'cli:PatentRequest',
    domain: 999,
  });
  assert.equal(unkEns.key, 'cli:unknown:PatentRequest');
  assert.equal(unkEns.ep.platform, 'unknown');

  // 懒建 shopee 的 PatentRequest 后，无 domain 的 PatentRequest 有 amazon/shopee 两个平台候选 → 归 unknown 不猜平台
  assert.equal(
    identity.recordEndpointKey({tool: 'cli:PatentRequest', domain: null}, endpointPlatformMap, endpoints),
    'cli:unknown:PatentRequest',
  );

  const root = mkdtempSync(join(tmpdir(), 'bo-static-hint-'));
  try {
    write(
      root,
      'selection-engine/programs/blueocean/t.mjs',
      [
        "await cliCall('ProductRequest', {}, {platform: 'amazon'});",
        "await cliCall('ProductRequest', {}, {domain: 601});",
        "await cliCall('ProductRequest', {}, {platform: 'ali1688'});",
        '',
      ].join('\n'),
    );
    const hints = (scanBlueoceanCallSites({root}).sites.get('cli:ProductRequest') ?? []).map(
      (s) => s.platformHint ?? null,
    );
    assert.deepEqual(hints, ['amazon', 'ali1688', 'ali1688'], 'platform: 字面量与 domain: 字面量都提取为 platformHint');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
