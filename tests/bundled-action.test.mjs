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
      'GET ' + api + '/contents/contracts%2Fapproved%2FVault.sol',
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

const workflow = readFileSync(new URL('../examples/crypto-audit-with-preview.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const examplePolicy = Object.fromEntries([...workflow.matchAll(/^  (AUDIT_[A-Z_]+): '([^']*)'$/gm)].map(([, key, value]) => [key, value]));
const inputNames = {
  AUDIT_INCLUDE_PATHS: 'INPUT_INCLUDE-PATHS', AUDIT_EXCLUDE_PATHS: 'INPUT_EXCLUDE-PATHS',
  AUDIT_MAX_FILES: 'INPUT_MAX-AUDIT-FILES', AUDIT_MAX_SOURCE_BYTES: 'INPUT_MAX-SOURCE-BYTES',
  AUDIT_MAX_TOTAL_SOURCE_BYTES: 'INPUT_MAX-TOTAL-SOURCE-BYTES',
  AUDIT_REQUIRE_ELIGIBLE_FILES: 'INPUT_REQUIRE-ELIGIBLE-FILES',
};

function workflowInputs(policy) {
  assert.deepEqual(Object.keys(policy).sort(), Object.keys(inputNames).sort());
  return Object.fromEntries(Object.entries(inputNames).map(([name, input]) => [input, policy[name]]));
}

function runWorkflowGate(marker, policy, evidence) {
  const gate = workflow.match(new RegExp(`^          node <<'${marker}'\\n([\\s\\S]*?)^          ${marker}$`, 'm'));
  assert.ok(gate, 'Missing executable workflow gate: ' + marker);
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
        ...policy, ...evidence,
        GITHUB_OUTPUT: output,
      },
      encoding: 'utf8', timeout: 5000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return { status: result.status, logs: result.stdout + result.stderr, output: readFileSync(output, 'utf8').trimEnd() };
  } finally {
    unlinkSync(output);
    rmdirSync(root);
  }
}

function runGuardedWorkflow(overrides = {}, provider = 'gemini', accessAllowed = true, modelOverrides = {}) {
  const policy = { ...examplePolicy, ...overrides };
  const inputs = workflowInputs(policy);
  const preview = invokeBundle({ ...inputs, 'INPUT_SCOPE-PREVIEW': 'true' });
  assert.deepEqual(preview.calls, listing);
  // The verifier runs after a failed preview for diagnostic evidence only.
  const verified = runWorkflowGate('AUDIT_SCOPE_JS', policy, {
    AUDIT_PLAN: JSON.stringify(preview.outputs['audit-plan']),
    PREVIEW_OUTCOME: preview.status === 0 ? 'success' : 'failure',
  });
  const accepted = verified?.status === 0;
  if (accepted) assert.ok(verified.output.startsWith('plan='), verified.logs);
  const plan = accepted ? JSON.parse(verified.output.slice('plan='.length)) : null;
  const selection = accessAllowed && plan?.eligibleFiles > 0 ? runWorkflowGate('AUDIT_PROVIDER_JS', policy, {
    AUDIT_PROVIDER: provider,
  }) : null;
  const selected = selection?.status === 0 ? Object.fromEntries(selection.output.split('\n').map(line => line.split('='))) : null;
  const secrets = Object.fromEntries(Object.keys(providerEndpoints).map(name => [name.toUpperCase() + '_API_KEY', 'synthetic-provider-key']));
  const models = { ...Object.fromEntries(Object.keys(providerEndpoints).map(name => [name.toUpperCase() + '_MODEL', 'synthetic-model'])), ...modelOverrides };
  const modelGate = selected ? runWorkflowGate('AUDIT_MODEL_JS', policy, {
    AUDIT_MODEL_CONFIGURED: String((models[selected.model_variable] ?? '') !== ''),
  }) : null;
  const audit = modelGate?.status === 0 ? invokeBundle({
    ...inputs, 'INPUT_API-PROVIDER': selected.provider, 'INPUT_API-KEY': secrets[selected.secret], 'INPUT_MODEL': models[selected.model_variable],
  }) : null;
  const gate = runWorkflowGate('AUDIT_COVERAGE_JS', policy, {
    SCOPE_RESULT: accepted ? 'success' : 'failure',
    AUDIT_ACCESS_ALLOWED: String(accessAllowed),
    AUDIT_RESULT: (selection !== null && selection.status !== 0) || (modelGate !== null && modelGate.status !== 0) ? 'failure' : audit === null ? 'skipped' : audit.status === 0 ? 'success' : 'failure',
    AUDIT_PLAN: plan === null ? '' : JSON.stringify(plan),
    AUDIT_COVERAGE: audit?.outputs['audit-coverage'] ? JSON.stringify(audit.outputs['audit-coverage']) : '',
  });
  return { preview, verified, plan, selection, modelGate, audit, gate };
}

test('guarded workflow withholds provider selection and rejects eligible scope without provider access', () => {
  const { preview, plan, selection, audit, gate } = runGuardedWorkflow({}, 'gemini', false);
  assert.equal(preview.status, 0);
  assert.ok(plan.eligibleFiles > 0);
  assert.equal(selection, null);
  assert.equal(audit, null);
  assert.equal(gate.status, 1);
  assert.equal(gate.output, '');
  assert.match(gate.logs, /intentionally withheld for fork or Dependabot PRs/);
});

test('copy-ready workflow wires the verified scope into the guarded provider job', () => {
  const auditJob = workflow.split('\n  audit:\n')[1].split('\n  coverage:\n')[0];
  assert.match(auditJob, /needs: scope\n/);
  assert.match(auditJob, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository &&\n\s+github\.actor != 'dependabot\[bot\]' &&\n\s+needs\.scope\.outputs\.plan != '' &&\n\s+fromJSON\(needs\.scope\.outputs\.plan\)\.eligibleFiles > 0/);
  assert.match(auditJob, /AUDIT_PROVIDER: 'gemini'/);
  assert.match(auditJob, /id: provider\n/);
  assert.match(auditJob, /AUDIT_PROVIDER_JS\n\s+- name: Require an explicitly configured provider model\n\s+env:\n\s+AUDIT_MODEL_CONFIGURED: \$\{\{ vars\[steps\.provider\.outputs\.model_variable\] != '' \}\}/);
  assert.match(auditJob, /AUDIT_MODEL_JS\n\s+- name: Run AI audit/);
  assert.match(auditJob, /api-provider: \$\{\{ steps\.provider\.outputs\.provider \}\}\n\s+api-key: \$\{\{ secrets\[steps\.provider\.outputs\.secret\] \}\}\n\s+model: \$\{\{ vars\[steps\.provider\.outputs\.model_variable\] \}\}/);
  assert.doesNotMatch(workflow.split('\n  audit:\n')[0], /secrets\[|AUDIT_PROVIDER/);
  for (const [name, input] of Object.entries(inputNames)) {
    const binding = input.slice('INPUT_'.length).toLowerCase() + ': ${{ env.' + name + ' }}';
    assert.ok(auditJob.includes(binding), 'Missing audit binding: ' + binding);
    assert.ok(workflow.split('\n  audit:\n')[0].includes(binding), 'Missing scope binding: ' + binding);
  }
});

for (const [provider, endpoint] of Object.entries(providerEndpoints)) {
  test(`guarded workflow selects only the matching ${provider} credential and model`, () => {
    const { selection, modelGate, audit, gate } = runGuardedWorkflow({}, provider);
    assert.equal(selection.status, 0, selection.logs);
    assert.equal(selection.output, `provider=${provider}\nsecret=${provider.toUpperCase()}_API_KEY\nmodel_variable=${provider.toUpperCase()}_MODEL`);
    assert.equal(modelGate.status, 0, modelGate.logs);
    assert.equal(modelGate.output, '');
    assert.equal(audit.status, 0, audit.stdout);
    assert.ok(audit.calls.includes('POST ' + endpoint));
    assert.equal(gate.status, 0, gate.logs);
  });
}

test('guarded workflow rejects arbitrary provider selections before provider or publication requests', () => {
  for (const provider of ['', 'OPENAI', 'GITHUB_TOKEN', '__proto__', 'openai\nsecret=GITHUB_TOKEN']) {
    const { selection, audit, gate } = runGuardedWorkflow({}, provider);
    assert.equal(selection.status, 1, selection.logs);
    assert.equal(selection.output, '');
    assert.doesNotMatch(selection.logs, /GITHUB_TOKEN|__proto__/);
    assert.equal(audit, null);
    assert.equal(gate.status, 1, gate.logs);
  }
});

test('guarded workflow rejects a missing selected model even when other provider models are configured', () => {
  for (const [provider, value] of [['gemini', undefined], ['openrouter', '']]) {
    const { preview, selection, modelGate, audit, gate } = runGuardedWorkflow({}, provider, true, {
      [provider.toUpperCase() + '_MODEL']: value,
    });
    assert.equal(preview.status, 0, preview.stdout);
    assert.deepEqual(preview.calls, listing);
    assert.equal(selection.status, 0, selection.logs);
    assert.equal(modelGate.status, 1, modelGate.logs);
    assert.match(modelGate.logs, /Set the selected provider model repository variable/);
    assert.equal(modelGate.output, '');
    assert.equal(audit, null);
    assert.equal(gate.status, 1, gate.logs);
    assert.equal(gate.output, '');
  }
});

test('default copy-ready workflow verifies the bundled preview before auditing and confirms coverage', () => {
  const { preview, verified, plan, audit, gate } = runGuardedWorkflow();
  assert.equal(preview.status, 0, preview.stdout);
  assert.equal(verified.status, 0, verified.logs);
  assert.deepEqual(plan, preview.outputs['audit-plan']);
  assert.equal(audit.status, 0, audit.stdout);
  assert.equal(gate.status, 0, gate.logs);
  assert.match(gate.logs, /All eligible files received confirmed reports/);
  const lines = gate.output.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('coverage-evidence='));
  assert.deepEqual(JSON.parse(lines[0].slice('coverage-evidence='.length)), {
    schemaVersion: 1, outcome: 'reports_confirmed', ...counts, reportedFiles: 1,
    pullRequestUrl: 'https://github.example.invalid/example/audit/pull/42',
    byExtension: { '.sol': { eligibleFiles: 1, reportedFiles: 1 } },
    limits: { maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144, requireEligibleFiles: false },
    providerUsage: { requestsAttempted: 1, sourceBytesAttempted: 17, sourceByteLimit: 262144, remainingSourceBytes: 262127 },
    reportCommentIds: [123],
  });
  assert.equal(lines[1], 'review-index=' + JSON.stringify({ headSha, baseSha, reportCommentIds: [123] }));
});

test('copy-ready workflow confirms empty scope without running the bundled audit', () => {
  const { preview, verified, plan, audit, gate } = runGuardedWorkflow({ AUDIT_INCLUDE_PATHS: 'missing/*' });
  assert.equal(preview.status, 0, preview.stdout);
  assert.equal(verified.status, 0, verified.logs);
  assert.equal(plan.eligibleFiles, 0);
  assert.equal(audit, null);
  assert.equal(gate.status, 0, gate.logs);
  assert.match(gate.logs, /No eligible files; no audit performed/);
  assert.ok(gate.output.startsWith('coverage-evidence='));
  const evidence = JSON.parse(gate.output.slice('coverage-evidence='.length));
  assert.equal(evidence.outcome, 'no_eligible_files');
  assert.equal(evidence.providerUsage, null);
  assert.deepEqual(evidence.reportCommentIds, []);
});

test('copy-ready workflow reconciles an empty required scope without running the bundled audit', () => {
  const { preview, verified, plan, selection, audit, gate } = runGuardedWorkflow({
    AUDIT_INCLUDE_PATHS: 'missing/*', AUDIT_REQUIRE_ELIGIBLE_FILES: 'true',
  });
  assert.equal(preview.status, 1, preview.stdout);
  assert.equal(preview.outputs['audit-plan'].scopeAccepted, false);
  assert.equal(verified.status, 1, verified.logs);
  assert.equal(verified.output, '');
  assert.match(verified.logs, /Review the approved path filters/);
  assert.equal(plan, null);
  assert.equal(selection, null);
  assert.equal(audit, null);
  assert.equal(gate.status, 1, gate.logs);
  assert.equal(gate.output, '');
});

test('copy-ready workflow rejects incomplete audit coverage when a file exceeds the byte limit', () => {
  const { preview, verified, plan, audit, gate } = runGuardedWorkflow({ AUDIT_MAX_SOURCE_BYTES: '1' });
  assert.equal(preview.status, 0, preview.stdout);
  assert.equal(verified.status, 0, verified.logs);
  assert.equal(plan.eligibleFiles, 1);
  assert.equal(audit.status, 1, audit.stdout);
  assert.ok(audit.calls.every(call => call.startsWith('GET ')), JSON.stringify(audit.calls));
  assert.equal(audit.outputs['audit-coverage'].failedByStage.preProvider, 1);
  assert.equal(audit.outputs['audit-coverage'].providerUsage.requestsAttempted, 0);
  assert.equal(gate.status, 1, gate.logs);
  assert.equal(gate.output, '');
});
