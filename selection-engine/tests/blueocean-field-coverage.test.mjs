// blueocean-field-coverage.test.mjs — 字段覆盖矩阵离线测试（不发请求、不花积分、不碰真实留痕）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';
import {fakeSourceIndex, write} from './_blueocean-field-coverage-helpers.mjs';

offlineEnv();
const paths = await import('../audit/blueocean-field-coverage/paths.mjs');
const cliDocs = await import('../audit/blueocean-field-coverage/cli-docs.mjs');
const identity = await import('../audit/blueocean-field-coverage/identity.mjs');
const coverage = await import('../audit/blueocean-field-coverage.mjs');

test('MCP 字段拆包：对象数组归并 data[]，doc 只作说明，null 不当 0', () => {
  const acc = paths.createFieldAccumulator();
  const response = {
    doc: {asin: 'ASIN', price: '价格', brand: '品牌', ratings_list: '评论分布', 'ratings_list.star_range': '档位'},
    data: {
      asin: 'B0TEST0001',
      price: 12.5,
      brand: null,
      ratings_list: [{star_range: '1-2', monthly_sales_share: 3.5}],
    },
  };
  const res = paths.collectResponseFields(acc, response, {channel: 'mcp'});
  assert.equal(res.payloadShape, 'object');
  paths.mergeDocFields(acc, response.doc, {rootPath: 'data', dataShape: 'object'});
  const fields = paths.finalizeFields(acc);
  const byPath = Object.fromEntries(fields.map((f) => [f.path, f]));
  assert.ok(byPath['data.asin']);
  assert.equal(byPath['data.price'].nonNullCount, 1);
  assert.equal(byPath['data.price'].description, '价格');
  assert.equal(byPath['data.brand'].nullCount, 1);
  assert.equal(byPath['data.brand'].zeroCount, 0);
  assert.ok(byPath['data.ratings_list[].star_range']);
  assert.equal(byPath['data.ratings_list[].star_range'].description, '档位');
  assert.equal(byPath['data.ratings_list'], undefined, '容器不单独计业务字段');
  assert.equal(byPath.doc, undefined, 'doc 不是业务字段');
});

test('0 / null / 哨兵分开统计，不把缺失写成 0', () => {
  const acc = paths.createFieldAccumulator();
  paths.collectResponseFields(
    acc,
    {data: {price: 0, monthly_sales_volume: -1, stock_count: null, reviews: -9999, star: 0}},
    {channel: 'mcp'},
  );
  const byPath = Object.fromEntries(paths.finalizeFields(acc).map((f) => [f.path, f]));
  assert.equal(byPath['data.price'].zeroCount, 1);
  assert.equal(byPath['data.price'].nullCount, 0);
  assert.equal(byPath['data.monthly_sales_volume'].sentinelCount, 1);
  assert.equal(byPath['data.stock_count'].nullCount, 1);
  assert.equal(byPath['data.stock_count'].nonNullCount, 0);
  assert.equal(byPath['data.reviews'].sentinelCount, 1);
  assert.equal(byPath['data.star'].zeroCount, 1);
});

test('CLI 无表头元组数组保留 colN 位置字段，不猜列名', () => {
  const acc = paths.createFieldAccumulator();
  paths.collectResponseFields(
    acc,
    {
      Code: 0,
      Data: [
        ['2026-12-22', '50', '2'],
        ['2026-12-21', '100', '2'],
      ],
    },
    {channel: 'cli'},
  );
  const fields = paths.finalizeFields(acc);
  assert.deepEqual(
    fields.map((f) => f.path),
    ['Data[].col0', 'Data[].col1', 'Data[].col2'],
  );
  assert.equal(fields[0].positional, true);
  assert.equal(fields[0].valueCount, 2);
  assert.deepEqual(fields[0].samples, ['2026-12-22', '2026-12-21']);
  assert.equal(fields[0].docOnly, false);
});

test('CLI 文档解析：只取 Response data 字段，不把请求参数混进来', () => {
  const md = [
    '### 2.1 Officially Disclosed Variant Sales (AsinSalesVolume)',
    '- **Credits consumed**: 5',
    '- **Request parameters**:',
    '  | Parameter | Type | Required | Description |',
    '  | ASIN | String | Yes | The ASIN |',
    '- **Response data**:',
    '  - `Data`: Value description `[ [<Record date>, <Sales record>, <Type>], .... ]`.',
    '',
    '### 2.2 Product Variant Data (ProductVariations)',
    '- **Credits consumed**: 10',
    '- **Response data**:',
    '  - `Data.Asin`: Child ASIN.',
    '  - `Data.Property`: Spec.',
  ].join('\n');
  const docs = cliDocs.parseCliDocs([{file: 'amazon-product-api.md', text: md}]);
  const asin = docs.get('amazon:AsinSalesVolume');
  assert.equal(asin.credits, 5);
  assert.deepEqual([...asin.fields.keys()], ['Data']);
  assert.equal(docs.get('amazon:ProductVariations').credits, 10);
  assert.ok(!docs.get('amazon:AsinSalesVolume').fields.has('ASIN'), '请求参数 ASIN 不混入响应字段');
});

test('CLI 同名端点文档按“平台×端点”隔离解析（回归：Amazon/1688 ProductRequest 不共用字段）', () => {
  // 夹具积分故意设成互不相同的合成值用于区分文档来源，非平台真实报价
  const md = (endpoint, credits, lines) =>
    [
      `### 1. ${endpoint} (${endpoint})`,
      `- **Credits consumed**: ${credits}`,
      '- **Request parameters**:',
      '  | Parameter | Type | Required | Description |',
      '  | ASIN | String | Yes | 请求参数不应混入 |',
      '- **Response data**:',
      ...lines.map(([k, v]) => `  - \`${k}\`: ${v}`),
      '',
      '- **Notes**: end',
    ].join('\n');
  const docs = cliDocs.parseCliDocs([
    {
      file: 'amazon-product-api.md',
      text: md('ProductRequest', 12, [
        ['Title', 'Amazon标题'],
        ['Price', 'Amazon价格'],
        ['AsinSalesCount', 'Amazon月销'],
      ]),
    },
    {
      file: '1688-api.md',
      text: md('ProductRequest', 5, [
        ['Title', '1688标题'],
        ['Price', '1688价格'],
        ['ServiceScoreDetail', '1688服务分明细'],
      ]),
    },
    {
      file: 'shopee-api.md',
      text: md('ProductRequest', 9, [
        ['Title', 'Shopee标题'],
        ['SalesCount', 'Shopee销量'],
      ]),
    },
    {
      file: 'amazon-other.md',
      text: md('ProductRequest', 12, [
        ['Price', '同平台后见说明不覆盖先见'],
        ['ExtraAmazonField', '同平台补充字段'],
      ]),
    },
  ]);

  assert.equal(docs.has('ProductRequest'), false, '不再以裸端点名作为文档键');
  const amzDoc = docs.get('amazon:ProductRequest');
  const aliDoc = docs.get('ali1688:ProductRequest');
  const shopeeDoc = docs.get('shopee:ProductRequest');
  assert.ok(amzDoc && aliDoc && shopeeDoc);
  assert.equal(amzDoc.platform, 'amazon');
  assert.equal(aliDoc.platform, 'ali1688');
  assert.equal(amzDoc.credits, 12);
  assert.equal(aliDoc.credits, 5);
  assert.deepEqual(amzDoc.files, ['amazon-product-api.md', 'amazon-other.md']);
  assert.deepEqual(aliDoc.files, ['1688-api.md']);
  assert.equal(amzDoc.fields.get('Price'), 'Amazon价格');
  assert.equal(aliDoc.fields.get('Price'), '1688价格');
  assert.equal(amzDoc.fields.get('Title'), 'Amazon标题');
  assert.equal(aliDoc.fields.get('Title'), '1688标题');
  assert.ok(amzDoc.fields.has('AsinSalesCount') && amzDoc.fields.has('ExtraAmazonField'));
  assert.ok(!amzDoc.fields.has('ServiceScoreDetail'), 'Amazon 文档不得混入 1688 字段');
  assert.ok(aliDoc.fields.has('ServiceScoreDetail'));
  assert.ok(
    !aliDoc.fields.has('AsinSalesCount') && !aliDoc.fields.has('ExtraAmazonField'),
    '1688 文档不得混入 Amazon 字段',
  );
  assert.ok(shopeeDoc.fields.has('SalesCount'));
  assert.ok(!shopeeDoc.fields.has('AsinSalesCount') && !shopeeDoc.fields.has('ServiceScoreDetail'));
  assert.ok(!amzDoc.fields.has('ASIN') && !aliDoc.fields.has('ASIN'), '请求参数不混入任一平台字段');

  assert.equal(cliDocs.cliPlatformOfFile('1688-api.md'), 'ali1688');
  assert.equal(cliDocs.cliPlatformOfFile('1688-api'), 'ali1688');
  assert.equal(cliDocs.cliPlatformOfFile('C:/tmp/1688-api.md'), 'ali1688');
  assert.equal(cliDocs.cliPlatformOfFile('amazon-product-api.md'), 'amazon');
  assert.equal(cliDocs.getCliDoc(docs, 'ali1688', 'ProductRequest'), aliDoc);
  assert.equal(cliDocs.getCliDoc(docs, 'ali1688', 'Missing'), null);
  assert.equal(cliDocs.getCliDoc(null, 'ali1688', 'ProductRequest'), null);

  const rec1688 = identity.cliIdentityForRecord({tool: 'cli:ProductRequest', domain: 601}, new Map(), docs);
  assert.equal(rec1688.key, 'cli:ali1688:ProductRequest');
  assert.equal(rec1688.doc, aliDoc, 'ensureEndpoint/cliIdentityForRecord 也按平台×端点取文档');
  const recAmz = identity.cliIdentityForRecord({tool: 'cli:ProductRequest', domain: 1}, new Map(), docs);
  assert.equal(recAmz.key, 'cli:amazon:ProductRequest');
  assert.equal(recAmz.doc, amzDoc);

  const {endpoints} = identity.buildEndpointUniverse({
    mcpNames: [],
    cliRows: [
      {file: 'amazon-product-api', names: ['ProductRequest'], count: 1},
      {file: '1688-api', names: ['ProductRequest'], count: 1},
      {file: 'shopee-api', names: ['ProductRequest'], count: 1},
    ],
    cliDocs: docs,
  });
  assert.equal(endpoints.get('cli:amazon:ProductRequest').doc, amzDoc);
  assert.equal(endpoints.get('cli:ali1688:ProductRequest').doc, aliDoc);
  assert.equal(endpoints.get('cli:shopee:ProductRequest').doc, shopeeDoc);
});

test('端到端同名 CLI 文档隔离：1688 纯 docOnly 端点只展开 1688 字段，Amazon 已观测说明不被抢', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-field-doc-iso-'));
  const resDir = join(root, 'cli-resources');
  try {
    write(
      root,
      'out/audit/tool-counts-2026-12-15.json',
      JSON.stringify({
        mcp: {total: 0, names: []},
        cli: {
          total: 3,
          rows: [
            {file: 'amazon-product-api', names: ['ProductRequest'], count: 1},
            {file: '1688-api', names: ['ProductRequest'], count: 1},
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
        '| [amazon-product-api.md](amazon-product-api.md) | `ProductRequest` | 1 |',
        '| [1688-api.md](1688-api.md) | `ProductRequest` | 1 |',
        '| [shopee-api.md](shopee-api.md) | `ProductRequest` | 1 |',
      ].join('\n'),
    );
    write(
      resDir,
      'amazon-product-api.md',
      [
        '### 1.1 Product Details (ProductRequest)',
        '- **Credits consumed**: 5',
        '- **Response data**:',
        '  - `Title`: Amazon标题',
        '  - `Price`: Amazon价格',
        '  - `AsinSalesCount`: Amazon月销',
        '',
      ].join('\n'),
    );
    write(
      resDir,
      '1688-api.md',
      [
        '### 4. Product Details (ProductRequest)',
        '- **Credits consumed**: 8',
        '- **Response data**:',
        '  - `Title`: 1688标题',
        '  - `Price`: 1688价格',
        '  - `ServiceScoreDetail`: 1688服务分明细',
        '',
      ].join('\n'),
    );
    write(
      resDir,
      'shopee-api.md',
      [
        '### 2.1 Product Details (ProductRequest)',
        '- **Credits consumed**: 6',
        '- **Response data**:',
        '  - `Title`: Shopee标题',
        '  - `SalesCount`: Shopee销量',
        '',
      ].join('\n'),
    );
    // 只放 Amazon ProductRequest 的真实回包（domain=1）；1688（domain=601）完全无回包，只能走本平台 docOnly
    write(
      root,
      'demo_raw/2026-12-24/run-doc-iso.jsonl',
      JSON.stringify({
        collectedAt: '2026-12-24T10:00:00Z',
        tool: 'cli:ProductRequest',
        domain: 1,
        args: {asin: 'B0TEST0001'},
        response: {Code: 0, Data: {Title: 'amz real', Price: 19.99, AsinSalesCount: 88}},
      }) + '\n',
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
    assert.ok(amzEp && aliEp);
    assert.equal(amzEp.observedSamples, 1);
    assert.deepEqual(amzEp.docFiles, ['amazon-product-api.md']);
    assert.equal(aliEp.observedSamples, 0);
    assert.deepEqual(aliEp.docFiles, ['1688-api.md']);
    assert.equal(aliEp.fieldCount, 3);
    assert.equal(aliEp.docOnlyFieldCount, 3);

    const amzFields = new Map(
      matrix.fields.filter((f) => f.endpointKey === 'cli:amazon:ProductRequest').map((f) => [f.fieldPath, f]),
    );
    const aliFields = new Map(
      matrix.fields.filter((f) => f.endpointKey === 'cli:ali1688:ProductRequest').map((f) => [f.fieldPath, f]),
    );
    assert.equal(amzFields.get('Data.Title').observed, true);
    assert.equal(amzFields.get('Data.Title').description, 'Amazon标题');
    assert.equal(amzFields.get('Data.Price').description, 'Amazon价格');
    assert.ok(amzFields.has('Data.AsinSalesCount'));
    assert.ok(!amzFields.has('Data.ServiceScoreDetail'), 'Amazon 矩阵行不得出现 1688 独有字段');

    assert.ok(aliFields.has('Data.Title') && aliFields.has('Data.Price') && aliFields.has('Data.ServiceScoreDetail'));
    assert.equal(aliFields.get('Data.Title').description, '1688标题');
    assert.equal(aliFields.get('Data.Price').description, '1688价格');
    assert.ok(!aliFields.has('Data.AsinSalesCount'), '1688 纯 docOnly 端点不得混入 Amazon 文档字段');
    assert.ok([...aliFields.values()].every((f) => f.observed === false && f.valueCount === 0));

    const shopeeFields = new Set(
      matrix.fields.filter((f) => f.endpointKey === 'cli:shopee:ProductRequest').map((f) => f.fieldPath),
    );
    assert.deepEqual([...shopeeFields].sort(), ['Data.SalesCount', 'Data.Title']);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('端点身份：MCP/CLI 同端点不同平台分开，范围外/运维不混入 US 蓝海', () => {
  const universe = identity.buildEndpointUniverse({
    mcpNames: [
      'potential_product',
      'category_voc_basedata',
      'tiktok_product_search',
      'common_usage_query',
      'global_consumer_preference_analysis',
    ],
    cliRows: [
      {file: 'amazon-product-api', names: ['ProductRequest', 'AsinSalesVolume'], count: 2},
      {file: '1688-api', names: ['ProductRequest'], count: 1},
      {file: 'account', names: ['CoinQuery'], count: 1},
      {file: 'shopee-api', names: ['ProductRequest'], count: 1},
    ],
    cliDocs: new Map(),
  });
  const {endpoints, endpointPlatformMap} = universe;
  assert.ok(endpoints.has('cli:amazon:ProductRequest'));
  assert.ok(endpoints.has('cli:ali1688:ProductRequest'));
  assert.equal(endpoints.get('cli:amazon:ProductRequest').scope, 'in_scope');
  assert.equal(endpoints.get('cli:ali1688:ProductRequest').scope, 'in_scope');
  assert.equal(endpoints.get('cli:shopee:ProductRequest').scope, 'out_of_scope');
  assert.equal(endpoints.get('cli:account:CoinQuery').scope, 'operational');
  assert.equal(endpoints.get('mcp:category_voc_basedata').scope, 'in_scope');
  assert.equal(endpoints.get('mcp:tiktok_product_search').scope, 'out_of_scope');
  assert.equal(endpoints.get('mcp:common_usage_query').scope, 'operational');
  assert.equal(endpoints.get('mcp:global_consumer_preference_analysis').scope, 'cross_platform');
  assert.equal(
    identity.recordEndpointKey({tool: 'cli:ProductRequest', domain: 1}, endpointPlatformMap, endpoints),
    'cli:amazon:ProductRequest',
  );
  assert.equal(
    identity.recordEndpointKey({tool: 'cli:ProductRequest', domain: 601}, endpointPlatformMap, endpoints),
    'cli:ali1688:ProductRequest',
  );
  assert.equal(
    identity.recordEndpointKey({tool: 'cli-fallback:potential_product', domain: null}, endpointPlatformMap, endpoints),
    'mcp:potential_product',
  );
});

test('CLI 文档解析真实变体：全角标题、斜杠多字段、BrandRequest 行内、散文不硬抠、非端点标题过滤', () => {
  const patentMd = [
    '## 1. PatentSearchFromKeyword（关键词/公司/人名/公告号查专利）',
    '- **Credits consumed**: 60 per page (max 30 records)',
    '- **Request parameters**:',
    '  | Keyword | String | Yes | 检索词 |',
    '- **Response data**: 数组，每条：`Photo`（专利图，**可能为 null**）/ `Title`（专利名）/ **`Similarity`**（相似度） / `PublicationNo`（公告号）',
    '',
    '## 3. PatentRequest（专利详情）',
    '- **Credits consumed**: 150 per patent (first query per account)',
    '- **Request parameters**:',
    '  | PublicationNo | String | Yes | 公告号 |',
    '- **Response data**:',
    '  - `Title` / `PublicationNo` / `PatentType`（4=外观设计）',
    '  - `Inventor` / `Applicant`',
    '',
    '## 侵权排查工作流',
    '- `WorkflowNotField`: 不应进入',
  ].join('\n');
  const brandMd = [
    '### 7.4 Brand Query (BrandRequest)',
    '- **Credits consumed**: 0 (live-measured — no charge on this endpoint)',
    '- **Response data** (`Data` object): `BrandName`; `Representation`; `Seller` (rows `[sellerName, productCount]`); `Products` (same shape as §7.3).',
    '- **Routing**: Amazon-domain endpoint (`--domain 1`).',
  ].join('\n');
  const accountMd = [
    '## 1. Query Credits Balance (CoinQuery)',
    '- **Credits consumed**: 0',
    '- **Response data**: data is [CoinQueryObject](./amazon-data-types.md#coinqueryobject), containing a `coin` (Integer) field representing balance.',
  ].join('\n');
  const socialMd = ['## 1. Reddit（domain=801）', '- **Response data**:', '  - `FakeField`: 不应建到 Reddit 端点'].join(
    '\n',
  );
  const knownEndpoints = new Set(['PatentSearchFromKeyword', 'PatentRequest', 'BrandRequest', 'CoinQuery']);
  const docs = cliDocs.parseCliDocs(
    [
      {file: 'amazon-patent-api.md', text: patentMd},
      {file: 'amazon-product-api.md', text: brandMd},
      {file: 'account.md', text: accountMd},
      {file: 'social-api.md', text: socialMd},
    ],
    {knownEndpoints},
  );
  const kw = docs.get('amazon:PatentSearchFromKeyword');
  assert.ok(kw, '全角括号标题应解析出 PatentSearchFromKeyword');
  assert.equal(kw.credits, 60);
  assert.ok(
    kw.fields.has('Photo') && kw.fields.has('Title') && kw.fields.has('Similarity') && kw.fields.has('PublicationNo'),
  );
  assert.equal(kw.fields.get('Photo'), '（专利图，可能为 null）');
  assert.equal(kw.fields.get('Similarity'), '（相似度）');
  assert.ok(!kw.fields.has('Keyword'), 'Request parameters 不混入');

  const pr = docs.get('amazon:PatentRequest');
  assert.ok(pr, '全角标题 PatentRequest（专利详情）应解析');
  assert.equal(pr.credits, 150);
  assert.deepEqual([...pr.fields.keys()], ['Title', 'PublicationNo', 'PatentType', 'Inventor', 'Applicant']);
  assert.equal(pr.fields.get('PatentType'), '（4=外观设计）');
  assert.ok(!pr.fields.has('WorkflowNotField'), '下一节工作流字段不混入');

  const brand = docs.get('amazon:BrandRequest');
  assert.ok(brand);
  assert.equal(brand.credits, 0);
  assert.deepEqual([...brand.fields.keys()], ['BrandName', 'Representation', 'Seller', 'Products']);
  assert.ok(
    !brand.fields.has('sellerName') && !brand.fields.has('productCount'),
    'rows 形状数组里的字段名不单独建字段',
  );

  const coin = docs.get('account:CoinQuery');
  assert.ok(coin, '散文 Response data 的端点仍有文档章节记录');
  assert.equal(coin.fields.size, 0, '纯散文引用 data-types 不硬抠字段名');
  assert.deepEqual(coin.files, ['account.md']);
  assert.equal(docs.has('social:Reddit'), false, 'domain 说明标题不在索引内时不当作端点');
});
