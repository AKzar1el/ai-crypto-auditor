import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bundle = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const stub = new URL('./fixtures/bundle-network-stub.mjs', import.meta.url).href;
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const api = '/api/v3/repos/example/audit';
const listing = [
  'GET ' + api + '/pulls/42',
  'GET ' + api + '/pulls/42/files',
  'GET ' + api + '/pulls/42',
];

function invokeBundle(inputs) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'crypto-audit-smoke-'));
  const event = join(root, 'event.json');
  const output = join(root, 'output');
  const summary = join(root, 'summary');
  const created = [];
  try {
    for (const [file, contents] of [
      [event, JSON.stringify({ pull_request: { number: 42, head: { sha: headSha }, base: { sha: baseSha } } })],
      [output, ''],
      [summary, ''],
    ]) {
      writeFileSync(file, contents, { flag: 'wx' });
      created.push(file);
    }
    // Do not inherit credentials, proxy settings, NODE_OPTIONS or workflow inputs.
    const env = {
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: event,
      GITHUB_REPOSITORY: 'example/audit',
      GITHUB_API_URL: 'https://github.example.invalid/api/v3',
      GITHUB_SERVER_URL: 'https://github.example.invalid',
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      'INPUT_GITHUB-TOKEN': 'synthetic-github-token',
      'INPUT_INCLUDE-PATHS': 'contracts/*',
      'INPUT_EXCLUDE-PATHS': 'Generated.sol',
      ...inputs,
    };
    const result = spawnSync(process.execPath, ['--import', stub, bundle], {
      env, encoding: 'utf8', timeout: 15_000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    const marker = result.stdout.split(/\r?\n/).find(line => line.startsWith('SMOKE_CALLS='));
    assert.ok(marker, result.stdout + result.stderr);
    const calls = JSON.parse(marker.slice('SMOKE_CALLS='.length));
    const outputText = readFileSync(output, 'utf8');
    // @actions/core writes multiline outputs using a randomly generated delimiter.
    const outputs = {};
    const lines = outputText.split(/\r?\n/);
    for (let i = 0; i < lines.length && lines[i];) {
      const [name, delimiter] = lines[i++].split('<<');
      assert.ok(name && delimiter);
      const value = [];
      while (i < lines.length && lines[i] !== delimiter) value.push(lines[i++]);
      assert.equal(lines[i++], delimiter, 'Missing output delimiter');
      assert.ok(!Object.hasOwn(outputs, name), 'Duplicate action output');
      outputs[name] = JSON.parse(value.join('\n'));
    }
    return { status: result.status, stdout: result.stdout, calls, outputs, summary: readFileSync(summary, 'utf8') };
  } finally {
    for (const file of created) unlinkSync(file);
    rmdirSync(root);
  }
}

const skippedByReason = { removed: 1, unsupported: 1, excluded: 1 };
const counts = { headSha, baseSha, changedFiles: 4, eligibleFiles: 1, skippedFiles: 3, skippedByReason };

for (const accepted of [true, false]) {
  test('bundled action writes verified scope plan when policy is ' + (accepted ? 'accepted' : 'rejected'), () => {
    const result = invokeBundle({
      'INPUT_SCOPE-PREVIEW': 'true',
      'INPUT_REQUIRE-ELIGIBLE-FILES': 'true',
      'INPUT_MAX-SOURCE-BYTES': '65536',
      'INPUT_MAX-TOTAL-SOURCE-BYTES': '262144',
      // Deliberately invalid provider inputs: preview must ignore them.
      'INPUT_API-PROVIDER': 'not-a-provider',
      ...(accepted ? {} : { 'INPUT_INCLUDE-PATHS': 'missing/*' }),
    });
    assert.equal(result.status, accepted ? 0 : 1, result.stdout);
    assert.deepEqual(result.calls, listing);
    assert.deepEqual(result.outputs, { 'audit-plan': {
      ...counts,
      ...(accepted ? {} : { eligibleFiles: 0, skippedFiles: 4, skippedByReason: { ...skippedByReason, excluded: 2 } }),
      byExtension: accepted ? { '.sol': { eligibleFiles: 1 } } : {},
      maxAuditFiles: null, maxSourceBytes: 65536, maxTotalSourceBytes: 262144,
      requireEligibleFiles: true, scopeAccepted: accepted,
    } });
    assert.match(result.summary, /This is not audit coverage/);
    assert.match(result.summary, accepted ? /Scope accepted/ : /Scope rejected/);
    if (accepted) assert.match(result.summary, /\| \.sol \| 1 \|/);
    assert.doesNotMatch(result.summary, /Vault\.sol|Generated\.sol|synthetic-github-token/);
  });
}

const providerEndpoints = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/models/synthetic-model:generateContent',
  anthropic: 'https://api.anthropic.com/v1/messages',
  openai: 'https://api.openai.com/v1/chat/completions',
  deepseek: 'https://api.deepseek.com/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
};

for (const [provider, endpoint] of Object.entries(providerEndpoints)) {
  test(`bundled ${provider} audit publishes a confirmed report and writes runner coverage and summary`, () => {
    const result = invokeBundle({
      'INPUT_API-PROVIDER': provider,
      'INPUT_API-KEY': 'synthetic-provider-key',
      'INPUT_MODEL': 'synthetic-model',
      'INPUT_MAX-TOTAL-SOURCE-BYTES': '100',
    });
    assert.equal(result.status, 0, result.stdout);
    assert.deepEqual(result.calls, [
      ...listing,
      'GET ' + api + '/contents/contracts%2FVault.sol',
      'GET ' + api + '/pulls/42',
      'POST ' + endpoint,
      'GET ' + api + '/pulls/42',
      'POST ' + api + '/issues/42/comments',
      'GET ' + api + '/pulls/42',
    ]);
    assert.deepEqual(result.outputs, { 'audit-coverage': {
      ...counts, reportedFiles: 1, failedFiles: 0, reportCommentIds: [123],
      byExtension: { '.sol': { eligibleFiles: 1, reportedFiles: 1, failedFiles: 0 } },
      failedByStage: { preProvider: 0, provider: 0, publication: 0 },
      providerUsage: { requestsAttempted: 1, sourceBytesAttempted: 17, sourceByteLimit: 100, remainingSourceBytes: 83 },
    } });
    assert.match(result.summary, /https:\/\/github\.example\.invalid\/example\/audit\/pull\/42#issuecomment-123/);
    assert.match(result.summary, /\| \.sol \| 1 \| 1 \| 0 \|/);
    assert.doesNotMatch(result.summary, /Vault\.sol|Synthetic audit finding|synthetic-provider-key/);
  });
}

test('bundle-generated preview and audit outputs satisfy the copy-ready coverage gate', () => {
  const limits = { 'INPUT_MAX-TOTAL-SOURCE-BYTES': '100' };
  const preview = invokeBundle({ ...limits, 'INPUT_SCOPE-PREVIEW': 'true' });
  const audit = invokeBundle({
    ...limits, 'INPUT_API-PROVIDER': 'openai', 'INPUT_API-KEY': 'synthetic-provider-key',
  });
  assert.equal(preview.status, 0, preview.stdout);
  assert.equal(audit.status, 0, audit.stdout);
  assert.deepEqual(preview.calls, listing);

  const workflow = readFileSync(new URL('../examples/crypto-audit-with-preview.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const gate = workflow.match(/^          node <<'AUDIT_COVERAGE_JS'\n([\s\S]*?)^          AUDIT_COVERAGE_JS$/m);
  assert.ok(gate, 'Missing executable workflow coverage gate');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'crypto-audit-gate-smoke-'));
  const output = join(root, 'output');
  writeFileSync(output, '', { flag: 'wx' });
  try {
    const result = spawnSync(process.execPath, ['-'], {
      input: gate[1].replace(/^ {10}/gm, ''),
      env: {
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        EXPECTED_HEAD: headSha, EXPECTED_BASE: baseSha,
        EXPECTED_PR_NUMBER: '42', GITHUB_SERVER_URL: 'https://github.example.invalid', GITHUB_REPOSITORY: 'example/audit',
        SCOPE_RESULT: 'success', AUDIT_RESULT: 'success',
        AUDIT_MAX_TOTAL_SOURCE_BYTES: limits['INPUT_MAX-TOTAL-SOURCE-BYTES'],
        AUDIT_PLAN: JSON.stringify(preview.outputs['audit-plan']),
        AUDIT_COVERAGE: JSON.stringify(audit.outputs['audit-coverage']),
        GITHUB_OUTPUT: output,
      },
      encoding: 'utf8', timeout: 5000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /All eligible files received confirmed reports/);
    const lines = readFileSync(output, 'utf8').trimEnd().split('\n');
    assert.equal(lines.length, 2);
    assert.ok(lines[0].startsWith('coverage-evidence='));
    assert.deepEqual(JSON.parse(lines[0].slice('coverage-evidence='.length)), {
      schemaVersion: 1, outcome: 'reports_confirmed', ...counts, reportedFiles: 1,
      pullRequestUrl: 'https://github.example.invalid/example/audit/pull/42',
      byExtension: { '.sol': { eligibleFiles: 1, reportedFiles: 1 } },
      limits: { maxAuditFiles: null, maxSourceBytes: null, maxTotalSourceBytes: 100, requireEligibleFiles: false },
      providerUsage: { requestsAttempted: 1, sourceBytesAttempted: 17, sourceByteLimit: 100, remainingSourceBytes: 83 },
      reportCommentIds: [123],
    });
    assert.equal(lines[1], 'review-index=' + JSON.stringify({ headSha, baseSha, reportCommentIds: [123] }));
  } finally {
    unlinkSync(output);
    rmdirSync(root);
  }
});
