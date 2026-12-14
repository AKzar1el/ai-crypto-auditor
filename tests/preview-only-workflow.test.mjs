import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const readExample = name => readFileSync(new URL('../examples/' + name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const preview = readExample('crypto-audit-preview-only.yml');
const full = readExample('crypto-audit-with-preview.yml');

test('standalone preview uses exactly the same scope policy and pinned scope job as the guarded audit example', () => {
  const sharedPolicy = workflow => workflow.match(/^env:\n([\s\S]*?)\njobs:/m)?.[1];
  const scopeJob = workflow => workflow.match(/^  scope:\n([\s\S]*?)(?=^  [a-z]+:\n|$(?![\s\S]))/m)?.[1].trimEnd();
  assert.ok(sharedPolicy(preview));
  assert.equal(sharedPolicy(preview), sharedPolicy(full));
  assert.ok(scopeJob(preview));
  assert.equal(scopeJob(preview), scopeJob(full));
  assert.match(preview, /uses: AKzar1el\/ai-crypto-auditor@[a-f0-9]{40}\n/);
  assert.match(preview, /scope-preview: 'true'/);
  assert.match(preview, /plan: \$\{\{ steps\.verify\.outputs\.plan \}\}/);
  assert.match(preview, /AUDIT_PLAN: \$\{\{ steps\.preview\.outputs\.audit-plan \}\}/);
  assert.match(preview, /EXPECTED_HEAD: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(preview, /EXPECTED_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
});

test('standalone preview is a read-only PR workflow with no provider credentials, audit jobs, or PR checkout', () => {
  assert.match(preview, /^name: AI Crypto Audit Scope Preview Only$/m);
  assert.match(preview, /^on:\n  pull_request:\n    types: \[opened, synchronize, reopened\]$/m);
  assert.match(preview, /^permissions: \{\}$/m);
  assert.match(preview, /^    permissions:\n      contents: read\n      pull-requests: read$/m);
  assert.match(preview, /^concurrency:\n  group: ai-crypto-audit-\$\{\{ github\.workflow \}\}-pr-\$\{\{ github\.event\.pull_request\.number \}\}\n  cancel-in-progress: true$/m);
  const jobs = preview.split('\njobs:\n')[1];
  assert.deepEqual([...jobs.matchAll(/^  ([\w-]+):$/gm)].map(match => match[1]), ['scope']);
  assert.equal([...jobs.matchAll(/^\s+uses:/gm)].length, 1);
  assert.doesNotMatch(preview, /secrets\.|api-key:|api-provider:|github-token:|pull_request_target|actions\/checkout|: write\b|audit-coverage|review-index/);
});

const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const plan = {
  headSha, baseSha, changedFiles: 3, eligibleFiles: 1, skippedFiles: 2,
  skippedByReason: { removed: 0, unsupported: 1, excluded: 1 },
  byExtension: { '.sol': { eligibleFiles: 1 } },
  maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144,
  requireEligibleFiles: false, scopeAccepted: true,
};

function runScope(rawPlan, overrides = {}) {
  const script = preview.match(/^          node <<'AUDIT_SCOPE_JS'\n([\s\S]*?)^          AUDIT_SCOPE_JS$/m)?.[1];
  assert.ok(script, 'The shared scope job must validate the plan before allowing an audit');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'crypto-audit-scope-'));
  const output = join(root, 'output');
  writeFileSync(output, '', { flag: 'wx' });
  try {
    const result = spawnSync(process.execPath, ['-'], {
      input: script.replace(/^ {10}/gm, ''),
      env: {
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        EXPECTED_HEAD: headSha, EXPECTED_BASE: baseSha, AUDIT_PLAN: rawPlan,
        AUDIT_MAX_FILES: '25', AUDIT_MAX_SOURCE_BYTES: '65536',
        AUDIT_MAX_TOTAL_SOURCE_BYTES: '262144', AUDIT_REQUIRE_ELIGIBLE_FILES: 'false',
        GITHUB_OUTPUT: output, ...overrides,
      },
      encoding: 'utf8', timeout: 5000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return { status: result.status, logs: result.stdout + result.stderr, output: readFileSync(output, 'utf8') };
  } finally {
    unlinkSync(output);
    rmdirSync(root);
  }
}

test('scope gate forwards only the revision-bound, validated plan fields', () => {
  const result = runScope(JSON.stringify({ ...plan, unexpected: 'do-not-forward',
    byExtension: { '.sol': { eligibleFiles: 1, unexpected: 'do-not-forward' } },
    skippedByReason: { ...plan.skippedByReason, unexpected: 'do-not-forward' },
  }));
  assert.equal(result.status, 0, result.logs);
  assert.deepEqual(JSON.parse(result.output.trim().slice('plan='.length)), plan);
  assert.doesNotMatch(result.output + result.logs, /do-not-forward/);
});

test('scope gate accepts verified empty and unlimited scope only when permitted', () => {
  const empty = { ...plan, eligibleFiles: 0, skippedFiles: 3, byExtension: {},
    skippedByReason: { removed: 1, unsupported: 1, excluded: 1 },
    maxAuditFiles: null, maxSourceBytes: null, maxTotalSourceBytes: null };
  const unlimited = { AUDIT_MAX_FILES: '', AUDIT_MAX_SOURCE_BYTES: '', AUDIT_MAX_TOTAL_SOURCE_BYTES: '' };
  const result = runScope(JSON.stringify(empty), unlimited);
  assert.equal(result.status, 0, result.logs);
  assert.deepEqual(JSON.parse(result.output.trim().slice('plan='.length)), empty);
  const required = runScope(JSON.stringify({ ...empty, requireEligibleFiles: true }), { ...unlimited, AUDIT_REQUIRE_ELIGIBLE_FILES: 'true' });
  assert.notEqual(required.status, 0);
  assert.equal(required.output, '');
});

test('scope gate fails closed before audit when revision, policy or counts contradict the plan', () => {
  for (const [label, raw, env] of [
    ['missing', '', {}], ['malformed', 'do-not-echo', {}],
    ['stale head', JSON.stringify({ ...plan, headSha: baseSha }), {}],
    ['invalid event base', JSON.stringify(plan), { EXPECTED_BASE: 'bad' }],
    ['rejected', JSON.stringify({ ...plan, scopeAccepted: false }), {}],
    ['changed count', JSON.stringify({ ...plan, changedFiles: 4 }), {}],
    ['skip count', JSON.stringify({ ...plan, skippedByReason: { ...plan.skippedByReason, removed: 1 } }), {}],
    ['extension count', JSON.stringify({ ...plan, byExtension: { '.sol': { eligibleFiles: 2 } } }), {}],
    ['unknown extension', JSON.stringify({ ...plan, byExtension: { '.txt': { eligibleFiles: 1 } } }), {}],
    ['file limit', JSON.stringify({ ...plan, maxAuditFiles: 26 }), {}],
    ['byte limit', JSON.stringify({ ...plan, maxSourceBytes: 1 }), {}],
    ['total budget', JSON.stringify({ ...plan, maxTotalSourceBytes: null }), {}],
    ['required policy', JSON.stringify({ ...plan, requireEligibleFiles: true }), {}],
    ['invalid config', JSON.stringify(plan), { AUDIT_MAX_FILES: 'NaN' }],
  ]) {
    const result = runScope(raw, env);
    assert.notEqual(result.status, 0, label);
    assert.equal(result.output, '', label);
    assert.match(result.logs, /Scope plan verification failed:/, label);
    assert.doesNotMatch(result.logs, /do-not-echo/, label);
  }
});
