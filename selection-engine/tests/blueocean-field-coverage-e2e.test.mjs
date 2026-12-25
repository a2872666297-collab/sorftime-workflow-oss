// blueocean-field-coverage-e2e.test.mjs — 消费判定 / 源码索引 / 端到端覆盖矩阵（从 blueocean-field-coverage.test.mjs 拆出）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';
import {ep, fakeSourceIndex, fieldOf, write} from './_blueocean-field-coverage-helpers.mjs';

offlineEnv();
const rules = await import('../audit/blueocean-field-coverage/rules.mjs');
const data = await import('../audit/blueocean-field-coverage/rules-data.mjs');
const sourceIndexMod = await import('../audit/blueocean-field-coverage/source-index.mjs');
const coverage = await import('../audit/blueocean-field-coverage.mjs');
const {REPO_ROOT} = await import('../audit/blueocean-field-coverage/sources.mjs');

test('消费判定：字典直接用途 + 源码规则 + 强标签证据；跨端点规则不串味', () => {
  const dictRules = rules.buildDictionaryRules();
  const price = rules.classifyField({
    endpoint: ep(),
    field: {path: 'data[].price'},
    dictRules,
    sourceIndex: fakeSourceIndex,
  });
  assert.equal(price.primaryRole, 'hard_gate');
  assert.equal(price.tags.gate, true);
  assert.ok(price.dictionaryKeys.includes('price'));
  assert.ok(!price.rules.includes('ali1688_quote_core'), '1688 规则不能套到 potential_product');

  const aliVar = rules.classifyField({
    endpoint: ep({key: 'mcp:ali1688_product_variations', toolName: 'ali1688_product_variations', platform: 'ali1688'}),
    field: {path: 'data[].price'},
    dictRules,
    sourceIndex: fakeSourceIndex,
  });
  assert.equal(aliVar.primaryRole, 'parsed_or_stored');
  assert.equal(aliVar.tags.accounting, false, '1688 变体价不冒充蓝海算账价');

  const kw = rules.classifyField({
    endpoint: ep({key: 'mcp:keyword_detail', toolName: 'keyword_detail'}),
    field: {path: 'data.sales_volume_90d'},
    dictRules,
    sourceIndex: fakeSourceIndex,
  });
  assert.equal(kw.tags.accounting, true);
  assert.equal(kw.dictionaryUnderreported, true, '字典只标直接报告用途，实际经派生进广告账');

  const trend = rules.classifyField({
    endpoint: ep({key: 'mcp:product_trend', toolName: 'product_trend'}),
    field: {path: 'data.data'},
    dictRules,
    sourceIndex: fakeSourceIndex,
  });
  assert.equal(trend.primaryRole, 'rank_score');
  assert.match(trend.note, /只传 type=SalesVolume/);

  const nested = rules.classifyField({
    endpoint: ep(),
    field: {path: 'data[].sub_category[].col0'},
    dictRules,
    sourceIndex: fakeSourceIndex,
  });
  assert.equal(nested.primaryRole, 'unconsumed');
  assert.equal(nested.confidence, 'high');

  const generic = rules.classifyField({
    endpoint: ep(),
    field: {path: 'data[].score'},
    dictRules,
    sourceIndex: fakeSourceIndex,
  });
  assert.equal(generic.primaryRole, 'unconfirmed');

  const unintegrated = rules.classifyField({
    endpoint: ep({key: 'mcp:category_voc_basedata', toolName: 'category_voc_basedata', support: 'none'}),
    field: {path: 'data[].price'},
    dictRules,
    sourceIndex: fakeSourceIndex,
  });
  assert.equal(unintegrated.primaryRole, 'unintegrated');

  const outside = rules.classifyField({
    endpoint: ep({
      key: 'mcp:tiktok_product_search',
      toolName: 'tiktok_product_search',
      platform: 'tiktok',
      scope: 'out_of_scope',
    }),
    field: {path: 'data[].price'},
    dictRules,
    sourceIndex: fakeSourceIndex,
  });
  assert.equal(outside.primaryRole, 'unintegrated');
});

test('真实源码索引：每条有标签的消费规则都能找到代码证据（防规则/代码漂移）', () => {
  const idx = sourceIndexMod.buildSourceIndex({root: REPO_ROOT});
  assert.ok(idx.files > 100, `应索引到大量蓝海/依赖源码，实际 ${idx.files}`);
  const hits = idx.findEvidence(['sales_volume_90d'], {areas: ['amazon'], limit: 1});
  assert.equal(hits.length, 1);
  assert.match(hits[0].file, /keyword\.mjs$/);
  for (const rule of rules.CURATED_RULES) {
    if (!Object.values(rule.tags ?? {}).some(Boolean)) continue;
    const found = idx.findEvidence(rule.evidenceTokens, {areas: rule.evidenceAreas ?? undefined, limit: 1});
    assert.ok(found.length > 0, `规则 ${rule.id} 的源码证据找不到：${rule.evidenceTokens.join(',')}`);
  }
});

test('端到端合成夹具：错误回包过滤、rawRef 展开、最新轮/历史/条件调用、未接入与文档字段', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-field-coverage-'));
  const resDir = join(root, 'cli-resources');
  try {
    write(
      root,
      'out/audit/tool-counts-2026-12-15.json',
      JSON.stringify({
        mcp: {
          total: 8,
          names: [
            'potential_product',
            'product_search',
            'ali1688_product_request',
            'keyword_detail',
            'category_voc_basedata',
            'tiktok_product_search',
            'common_usage_query',
            'similar_product_feature',
            'category_trend',
          ],
        },
        cli: {
          total: 5,
          rows: [
            {file: 'amazon-product-api', names: ['ProductRequest', 'AsinSalesVolume'], count: 2},
            {file: '1688-api', names: ['ProductRequest'], count: 1},
            {file: 'account', names: ['CoinQuery'], count: 1},
            {file: 'shopee-api', names: ['ProductRequest'], count: 1},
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
        '| [amazon-product-api.md](amazon-product-api.md) | `ProductRequest, AsinSalesVolume` | 2 |',
        '| [1688-api.md](1688-api.md) | `ProductRequest` | 1 |',
        '| [account.md](account.md) | `CoinQuery` | 1 |',
        '| [shopee-api.md](shopee-api.md) | `ProductRequest` | 1 |',
      ].join('\n'),
    );
    write(
      resDir,
      'amazon-product-api.md',
      [
        '### 2.1 Officially Disclosed Variant Sales (AsinSalesVolume)',
        '- **Credits consumed**: 5',
        '- **Response data**:',
        '  - `Data`: Value description `[ [<Record date>, <Sales record>, <Type>], .... ]`.',
        '',
        '### 2.2 Product Request (ProductRequest)',
        '- **Credits consumed**: 5',
        '- **Response data**:',
        '  - `Data.Title`: Product title.',
        '  - `Data.Price`: Price.',
      ].join('\n'),
    );
    const rawRecords = [
      {
        collectedAt: '2026-12-23T20:00:00Z',
        tool: 'potential_product',
        args: {amz_site: 'US'},
        response: {
          doc: {asin: 'ASIN', price: '价格', monthly_sales_volume: '月销', sub_category: '子类目'},
          data: [
            {
              asin: 'B0TEST0001',
              price: 29.99,
              monthly_sales_volume: 150,
              sub_category: [['Home & Kitchen', '123', 1, '20261201']],
            },
          ],
        },
      },
      {
        collectedAt: '2026-12-23T20:00:01Z',
        tool: 'potential_product',
        args: {amz_site: 'US'},
        response: 'No data available.',
      },
      {
        collectedAt: '2026-12-23T20:00:02Z',
        tool: 'product_search',
        args: {amz_site: 'GB'},
        response: {doc: {asin: 'ASIN'}, data: [{asin: 'B0GB000001', price: 20}]},
      },
      {
        collectedAt: '2026-12-23T20:00:03Z',
        tool: 'ali1688_product_request',
        args: {product_id: '1'},
        response: {
          doc: {title: '标题', price: '价格', stock_count: '库存', wholesale_price_range: '阶梯'},
          data: {
            title: '木托盘',
            price: '10.6',
            stock_count: null,
            min_order_quantity: 1,
            wholesale_price_range: [{price: '10.6', purchase_quantity: 1}],
          },
        },
      },
      {
        collectedAt: '2026-12-23T20:00:04Z',
        tool: 'ali1688_product_request',
        args: {product_id: '2'},
        response: {
          doc: {stock_count: '库存'},
          data: {title: '木托盘2', price: '11', stock_count: 0, min_order_quantity: 1},
        },
      },
      {
        collectedAt: '2026-12-23T20:00:05Z',
        tool: 'keyword_detail',
        args: {amz_site: 'US', keyword: 'tray'},
        response: {
          doc: {
            keyword: '词',
            cpc: 'cpc',
            click_90d: '点击',
            sales_volume_90d: '成交',
            search_conversion_rate_90d: '转化',
          },
          data: {keyword: 'tray', cpc: 0.5, click_90d: 1000, sales_volume_90d: 50, search_conversion_rate_90d: 5},
        },
      },
      {
        collectedAt: '2026-12-23T20:00:06Z',
        tool: 'category_voc_basedata',
        args: {amz_site: 'US'},
        response: {doc: {asin: 'ASIN'}, data: [{asin: 'B0VOC00001', title: 'voc'}]},
      },
      {
        collectedAt: '2026-12-23T20:00:07Z',
        tool: 'tiktok_product_search',
        args: {},
        response: {doc: {product_id: 'ID'}, data: [{product_id: 'T1', product_name: 'x'}]},
      },
      {
        collectedAt: '2026-12-23T20:00:08Z',
        tool: 'common_usage_query',
        args: {},
        response: {doc: {credit_left: '余额'}, data: {credit_left: 123}},
      },
      {
        collectedAt: '2026-12-23T20:00:09Z',
        tool: 'cli:CoinQuery',
        domain: 1,
        args: {},
        response: {Code: 0, Data: {Coin: 10}},
      },
      {
        collectedAt: '2026-12-23T20:00:10Z',
        tool: 'cli:AsinSalesVolume',
        domain: 1,
        args: {asin: 'B0TEST0001'},
        response: {rawRef: 'series/_cli/data/raw/2026-12-24/AsinSalesVolume-big.json'},
      },
      {
        collectedAt: '2026-12-23T20:00:11Z',
        tool: 'cli:ProductRequest',
        domain: 1,
        args: {asin: 'B0TEST0001'},
        response: {Code: 0, Data: {Title: 't', Price: 10}},
      },
    ];
    write(root, 'demo_raw/2026-12-23/run-test.jsonl', rawRecords.map((r) => JSON.stringify(r)).join('\n') + '\n');
    write(
      root,
      'series/_cli/data/raw/2026-12-24/AsinSalesVolume-big.json',
      JSON.stringify({
        Code: 0,
        Data: [
          ['2026-12-22', '50', '2'],
          ['2026-12-21', '100', '2'],
        ],
      }),
    );
    write(
      root,
      'series/amazon/data/raw/2026-12-24/category_trend-123.json',
      JSON.stringify({doc: {docKey: 'x'}, data: [202401, 100, 202501, 110]}),
    );
    write(
      root,
      'out/audit/blueocean-attempts.jsonl',
      [
        JSON.stringify({at: '2026-12-22T00:00:00.000Z', runId: 'run_test_old', site: 'US'}),
        JSON.stringify({at: '2026-12-23T20:20:04.470Z', runId: 'run_test_latest', site: 'US', qualified: 1}),
      ].join('\n') + '\n',
    );
    write(
      root,
      'out/blueocean/2026-12-23-US-test/blueocean.json',
      JSON.stringify({generatedAt: '2026-12-23T20:20:04.470Z', site: 'US'}),
    );
    write(
      root,
      'out/audit/call-ledger.jsonl',
      [
        JSON.stringify({runId: 'run_test_latest', tool: 'potential_product'}),
        JSON.stringify({runId: 'run_test_latest', tool: 'potential_product'}),
        JSON.stringify({runId: 'run_test_latest', tool: 'ali1688_product_request'}),
        JSON.stringify({runId: 'run_test_latest', tool: 'keyword_detail'}),
      ].join('\n') + '\n',
    );
    write(
      root,
      'selection-engine/programs/blueocean/stage4.mjs',
      "await callCapability(adapter, 'product.similarFeatures');\n",
    );

    const matrix = await coverage.buildCoverageMatrix({
      root,
      cliResourcesDir: resDir,
      includeSeries: true,
      strictEvidence: false,
      sourceIndex: fakeSourceIndex,
    });
    assert.equal(matrix.summary.inputs.latestRunId, 'run_test_latest');
    assert.equal(matrix.summary.inputs.latestLedgerRows, 4);
    assert.equal(matrix.inputs.rawLogStats.rawRefsExpanded, 1);
    assert.equal(matrix.inputs.rawLogStats.parseErrors, 0);

    const pot = matrix.endpoints.find((e) => e.key === 'mcp:potential_product');
    assert.equal(pot.support, 'latest');
    assert.equal(pot.latestCalls, 2);
    assert.equal(pot.emptySamples, 1, 'No data available 计空回包，不生成字段');
    const ps = matrix.endpoints.find((e) => e.key === 'mcp:product_search');
    assert.equal(ps.nonUsSamples, 1, 'product_search 非 US 样本跳过');
    assert.equal(ps.observedSamples, 0);
    assert.equal(ps.fieldCount, 0);
    assert.equal(fieldOf(matrix, 'potential_product', 'data'), undefined);
    assert.equal(fieldOf(matrix, 'potential_product', 'data[].price').primaryRole, 'hard_gate');
    assert.equal(fieldOf(matrix, 'potential_product', 'data[].sub_category[].col0').primaryRole, 'unconsumed');

    const stock = fieldOf(matrix, 'ali1688_product_request', 'data.stock_count');
    assert.equal(stock.valueCount, 2);
    assert.equal(stock.nullCount, 1);
    assert.equal(stock.zeroCount, 1);
    assert.equal(stock.nonNullCount, 1);
    assert.equal(stock.primaryRole, 'accounting_cost');

    const kw = fieldOf(matrix, 'keyword_detail', 'data.sales_volume_90d');
    assert.equal(kw.dictionaryUnderreported, true);
    assert.equal(kw.tags.accounting, true);

    const voc = matrix.endpoints.find((e) => e.key === 'mcp:category_voc_basedata');
    assert.equal(voc.support, 'none');
    const vocField = matrix.fields.find((f) => f.tool === 'category_voc_basedata' && f.fieldPath === 'data[].asin');
    assert.ok(vocField);
    assert.equal(vocField.primaryRole, 'unintegrated');

    assert.equal(matrix.endpoints.find((e) => e.key === 'mcp:tiktok_product_search').scope, 'out_of_scope');
    assert.equal(matrix.endpoints.find((e) => e.key === 'cli:account:CoinQuery').scope, 'operational');
    assert.equal(matrix.endpoints.find((e) => e.key === 'cli:amazon:ProductRequest').support, 'none');
    assert.equal(matrix.endpoints.find((e) => e.key === 'mcp:similar_product_feature').support, 'conditional');

    const asinVol = matrix.fields.find((f) => f.tool === 'cli:AsinSalesVolume' && f.fieldPath === 'Data[].col0');
    assert.ok(asinVol);
    assert.equal(asinVol.positionLabel, data.POSITIONAL_LABELS['cli:AsinSalesVolume'][0]);
    assert.equal(asinVol.primaryRole, 'unintegrated');
    const cliProduct = matrix.fields.find((f) => f.tool === 'cli:ProductRequest' && f.fieldPath === 'Data.Title');
    assert.ok(cliProduct);
    const trendField = matrix.fields.find((f) => f.tool === 'category_trend' && f.fieldPath === 'data');
    assert.equal(trendField.primaryRole, 'unintegrated');
    assert.equal(
      matrix.fields.find((f) => f.tool === 'category_trend' && f.fieldPath === 'data.docKey'),
      undefined,
    );

    assert.equal(new Set(matrix.fields.map((f) => f.id)).size, matrix.fields.length, '字段 id 唯一');
    const inScopeActive = matrix.fields.filter((f) => f.scope === 'in_scope' && f.endpointSupport !== 'none');
    assert.equal(matrix.summary.fields.activeTotal, inScopeActive.length);
    assert.ok(inScopeActive.every((f) => f.roles.length > 0));
    assert.ok(!inScopeActive.some((f) => f.tags.gate && f.endpointSupport === 'none'));
    assert.ok(matrix.recommendations.some((r) => r.title.includes('库存字段')));
    assert.ok(matrix.recommendations.some((r) => r.title.includes('数据字典漏标')));

    const out = coverage.writeCoverageOutputs(matrix, {root, outJson: 'out/x.json', outMd: 'docs/x.md'});
    assert.ok(existsSync(out.jsonPath));
    assert.ok(existsSync(out.mdPath));
    const jsonText = readFileSync(out.jsonPath, 'utf8');
    const parsed = JSON.parse(jsonText);
    assert.equal(parsed.fields.length, matrix.fields.length);
    const md = readFileSync(out.mdPath, 'utf8');
    const sha = createHash('sha256').update(jsonText).digest('hex');
    assert.ok(md.includes(sha));
    assert.ok(md.includes('## 一、先看结论'));
    assert.ok(md.includes('## 七、补维建议'));
    assert.ok(md.includes('cli:AsinSalesVolume'));
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('源码索引相关模块：无机械拆分，通过模块健康门禁', async () => {
  const {scanModuleHealth} = await import('../audit/module-health.mjs');
  const r = scanModuleHealth({root: REPO_ROOT});
  assert.equal(r.findings.length, 0, JSON.stringify(r.findings.slice(0, 3)));
});
