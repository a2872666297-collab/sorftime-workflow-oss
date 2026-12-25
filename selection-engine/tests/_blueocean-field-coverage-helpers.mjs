// _blueocean-field-coverage-helpers.mjs — blueocean-field-coverage 测试共用夹具
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

export const fakeSourceIndex = {
  files: 1,
  byToken: new Map(),
  hasToken: () => true,
  findEvidence: (tokens, {limit = 6} = {}) =>
    (tokens ?? []).slice(0, limit).map((token, i) => ({
      file: 'fixture.mjs',
      area: 'blueocean',
      line: i + 1,
      kind: 'prop',
      token,
    })),
};

export function ep(over = {}) {
  return {
    key: 'mcp:potential_product',
    toolName: 'potential_product',
    channel: 'mcp',
    platform: 'amazon',
    scope: 'in_scope',
    scopeReason: 'Amazon 数据接口',
    support: 'latest',
    ...over,
  };
}

export function write(root, rel, text) {
  const file = join(root, rel);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, text);
}

export function fieldOf(matrix, tool, path) {
  return matrix.fields.find((f) => f.tool === tool && f.fieldPath === path && f.endpointSupport !== 'none');
}
