import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const readExample = name => readFileSync(new URL('../examples/' + name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const preview = readExample('crypto-audit-preview-only.yml');
const full = readExample('crypto-audit-with-preview.yml');

test('README audit and preview quickstarts use the reviewed pin and bounded example policy', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const auditSnippet = readme.match(/```yaml\n(name: AI Crypto Audit\n[\s\S]*?)\n```/)?.[1];
  const previewSnippet = readme.match(/```yaml\n(- name: Preview audit scope\n[\s\S]*?)\n```/)?.[1];
  const pin = preview.match(/uses: AKzar1el\/ai-crypto-auditor@([a-f0-9]{40})\n/)?.[1];
  assert.ok(auditSnippet && previewSnippet && pin);
  const policy = {
    'include-paths': 'AUDIT_INCLUDE_PATHS', 'exclude-paths': 'AUDIT_EXCLUDE_PATHS',
    'max-audit-files': 'AUDIT_MAX_FILES', 'max-source-bytes': 'AUDIT_MAX_SOURCE_BYTES',
    'max-total-source-bytes': 'AUDIT_MAX_TOTAL_SOURCE_BYTES',
    'require-eligible-files': 'AUDIT_REQUIRE_ELIGIBLE_FILES',
  };
  for (const snippet of [auditSnippet, previewSnippet]) {
    assert.ok(snippet.includes(`uses: AKzar1el/ai-crypto-auditor@${pin}\n`));
    for (const [input, variable] of Object.entries(policy)) {
      const expected = preview.match(new RegExp(`^  ${variable}: '([^']+)'$`, 'm'))?.[1];
      assert.ok(expected, variable);
      assert.ok(snippet.split('\n').some(line => line.trim() === `${input}: '${expected}'`), input);
    }
  }
  assert.match(auditSnippet, /^permissions: \{\}$/m);
  assert.match(auditSnippet, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository && github\.actor != 'dependabot\[bot\]'/);
  assert.match(auditSnippet, /^    permissions:\n      contents: read\n      pull-requests: write$/m);
  assert.doesNotMatch(auditSnippet, /pull_request_target|actions\/checkout/);
  assert.match(previewSnippet, /scope-preview: 'true'/);
  assert.doesNotMatch(previewSnippet, /secrets\.|api-key:|api-provider:|model:|github-token:/);
});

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
  assert.match(preview, /id: verify\n        if: \$\{\{ !cancelled\(\) \}\}/);
  assert.match(preview, /PREVIEW_OUTCOME: \$\{\{ steps\.preview\.outcome \}\}/);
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
  const summary = join(root, 'summary');
  writeFileSync(output, '', { flag: 'wx' });
  writeFileSync(summary, '', { flag: 'wx' });
  try {
    const result = spawnSync(process.execPath, ['-'], {
      input: script.replace(/^ {10}/gm, ''),
      env: {
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        EXPECTED_HEAD: headSha, EXPECTED_BASE: baseSha, AUDIT_PLAN: rawPlan, PREVIEW_OUTCOME: 'success',
        AUDIT_MAX_FILES: '25', AUDIT_MAX_SOURCE_BYTES: '65536',
        AUDIT_MAX_TOTAL_SOURCE_BYTES: '262144', AUDIT_REQUIRE_ELIGIBLE_FILES: 'false',
        GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...overrides,
      },
      encoding: 'utf8', timeout: 5000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return { status: result.status, logs: result.stdout + result.stderr, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') };
  } finally {
    unlinkSync(output);
    unlinkSync(summary);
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
  assert.doesNotMatch(result.summary, /do-not-forward/);
  assert.match(result.summary, /Copy verified scope plan JSON/);
  const copied = result.summary.match(/```json\n([\s\S]*?)\n```/)?.[1];
  assert.ok(copied, 'Reviewers can copy the same sanitized plan from the summary');
  assert.deepEqual(JSON.parse(copied), plan);
  assert.match(result.summary, /not approval to disclose source/i);
});

const offlineVerifier = new URL('../examples/verify-coverage-record.mjs', import.meta.url);
const offlineDemo = new URL('../examples/offline-review-demo/', import.meta.url);
const trustedPolicy = { maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144, requireEligibleFiles: false };
const contextUrl = 'https://github.example.invalid/example/contracts/pull/42';

function runOfflineScope(record, policy = trustedPolicy, extra = []) {
  const result = spawnSync(process.execPath, [
    fileURLToPath(offlineVerifier), contextUrl, headSha, baseSha,
    '--expected-limits', JSON.stringify(policy), '--scope-plan', ...extra,
  ], { input: JSON.stringify(record), encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

test('offline scope review consumes the actual sanitized scope gate output without authorizing disclosure', () => {
  const gate = runScope(JSON.stringify(plan));
  assert.equal(gate.status, 0, gate.logs);
  const copied = JSON.parse(gate.summary.match(/```json\n([\s\S]*?)\n```/)?.[1]);
  assert.deepEqual(JSON.parse(readFileSync(new URL('scope-plan.json', offlineDemo), 'utf8')), copied);
  assert.deepEqual(JSON.parse(readFileSync(new URL('trusted-policy.json', offlineDemo), 'utf8')), trustedPolicy);
  const result = runOfflineScope({ ...copied, unexpected: 'do-not-echo' });
  assert.equal(result.status, 0, result.stderr);
  const review = JSON.parse(result.stdout);
  assert.equal(review.outcome, 'scope_plan_matches');
  assert.equal(review.maxProviderAttempts, 1);
  assert.equal(review.maxRawSourceBytes, '65536');
  assert.equal(review.trustedLimitsMatched, true);
  assert.equal(review.revisionsMatched, true);
  assert.deepEqual(review.byExtension, copied.byExtension);
  for (const key of ['pullRequestUrlVerified', 'authenticityVerified', 'pathFiltersVerified',
    'sourceSizesVerified', 'auditCoverageVerified', 'providerAccessAuthorized']) assert.equal(review[key], false, key);
  assert.doesNotMatch(result.stdout + result.stderr, /do-not-echo/);
  const demo = spawnSync(process.execPath, [
    fileURLToPath(offlineVerifier), contextUrl, headSha, baseSha,
    '--evidence-file', fileURLToPath(new URL('scope-plan.json', offlineDemo)),
    '--expected-limits-file', fileURLToPath(new URL('trusted-policy.json', offlineDemo)), '--scope-plan',
  ], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.ifError(demo.error);
  assert.equal(demo.status, 0, demo.stderr);
  assert.deepEqual(JSON.parse(demo.stdout), review);
});

test('offline scope review rejects mismatched policy, identity, counts and policy contradictions', () => {
  for (const [label, invalid, policy] of [
    ['stale head', { ...plan, headSha: baseSha }, trustedPolicy],
    ['stale base', { ...plan, baseSha: headSha }, trustedPolicy],
    ['changed count', { ...plan, changedFiles: 4 }, trustedPolicy],
    ['skip count', { ...plan, skippedByReason: { ...plan.skippedByReason, removed: 1 } }, trustedPolicy],
    ['unknown extension', { ...plan, byExtension: { '.txt': { eligibleFiles: 1 } } }, trustedPolicy],
    ['policy mismatch', { ...plan, maxSourceBytes: null }, trustedPolicy],
    ['rejected', { ...plan, scopeAccepted: false }, trustedPolicy],
    ['over file cap', { ...plan, maxAuditFiles: 1, eligibleFiles: 2, skippedFiles: 1,
      skippedByReason: { removed: 0, unsupported: 1, excluded: 0 }, byExtension: { '.sol': { eligibleFiles: 2 } } },
      { ...trustedPolicy, maxAuditFiles: 1 }],
    ['required empty', { ...plan, eligibleFiles: 0, skippedFiles: 3, byExtension: {},
      skippedByReason: { removed: 1, unsupported: 1, excluded: 1 }, requireEligibleFiles: true },
      { ...trustedPolicy, requireEligibleFiles: true }],
  ]) {
    const result = runOfflineScope({ ...invalid, unexpected: 'do-not-echo' }, policy);
    assert.notEqual(result.status, 0, label);
    assert.equal(result.stdout, '', label);
    assert.doesNotMatch(result.stderr, /do-not-echo/, label);
  }
  const incompatible = runOfflineScope(plan, trustedPolicy, ['--review-queue-json']);
  assert.notEqual(incompatible.status, 0);
  assert.equal(incompatible.stdout, '');
  const untrusted = spawnSync(process.execPath, [fileURLToPath(offlineVerifier), contextUrl, headSha, baseSha, '--scope-plan'],
    { input: JSON.stringify(plan), encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.ifError(untrusted.error);
  assert.notEqual(untrusted.status, 0);
  assert.equal(untrusted.stdout, '');
});

test('offline scope review handles empty, unlimited, and exact large byte ceilings', () => {
  const empty = { ...plan, eligibleFiles: 0, skippedFiles: 3, byExtension: {},
    skippedByReason: { removed: 1, unsupported: 1, excluded: 1 } };
  const zero = runOfflineScope(empty);
  assert.equal(zero.status, 0, zero.stderr);
  assert.equal(JSON.parse(zero.stdout).outcome, 'no_eligible_files');
  assert.equal(JSON.parse(zero.stdout).maxProviderAttempts, 0);
  assert.equal(JSON.parse(zero.stdout).maxRawSourceBytes, '0');
  const large = { ...plan, eligibleFiles: 2, skippedFiles: 1,
    skippedByReason: { removed: 0, unsupported: 1, excluded: 0 },
    byExtension: { '.sol': { eligibleFiles: 2 } } };
  for (const [perFile, total, expected] of [
    [Number.MAX_SAFE_INTEGER, null, '18014398509481982'],
    [65536, 1000, '1000'], [null, 1000, '1000'], [null, null, null],
  ]) {
    const policy = { ...trustedPolicy, maxSourceBytes: perFile, maxTotalSourceBytes: total };
    const result = runOfflineScope({ ...large, ...policy }, policy);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).maxRawSourceBytes, expected);
  }
});

test('verified scope shows the configured disclosure ceiling for one audit', () => {
  for (const [label, perFile, total, expected] of [
    ['per-file tighter', 65536, 262144, '65536'],
    ['total tighter', 65536, 1000, '1000'],
    ['per-file only', 65536, null, '65536'],
    ['total only', null, 262144, '262144'],
    ['neither configured', null, null, 'Not bounded by configured byte limits'],
  ]) {
    const result = runScope(JSON.stringify({ ...plan, maxSourceBytes: perFile, maxTotalSourceBytes: total }), {
      AUDIT_MAX_SOURCE_BYTES: perFile === null ? '' : String(perFile),
      AUDIT_MAX_TOTAL_SOURCE_BYTES: total === null ? '' : String(total),
    });
    assert.equal(result.status, 0, label);
    assert.ok(result.summary.includes('| Provider audit attempts | 1 |'), label);
    assert.ok(result.summary.includes(`| Raw source bytes | ${expected} |`), label);
    assert.match(result.summary, /not actual usage/i, label);
    assert.match(result.summary, /not audit coverage/i, label);
  }
});

test('disclosure ceiling uses exact integer arithmetic for large configured limits', () => {
  const large = { ...plan, eligibleFiles: 2, skippedFiles: 1,
    skippedByReason: { removed: 0, unsupported: 1, excluded: 0 },
    byExtension: { '.sol': { eligibleFiles: 2 } },
    maxSourceBytes: Number.MAX_SAFE_INTEGER, maxTotalSourceBytes: null };
  const result = runScope(JSON.stringify(large), {
    AUDIT_MAX_SOURCE_BYTES: String(large.maxSourceBytes), AUDIT_MAX_TOTAL_SOURCE_BYTES: '',
  });
  assert.equal(result.status, 0, result.logs);
  assert.match(result.summary, /\| Provider audit attempts \| 2 \|/);
  assert.match(result.summary, /\| Raw source bytes \| 18014398509481982 \|/);
});

test('scope gate accepts verified empty and unlimited scope only when permitted', () => {
  const empty = { ...plan, eligibleFiles: 0, skippedFiles: 3, byExtension: {},
    skippedByReason: { removed: 1, unsupported: 1, excluded: 1 },
    maxAuditFiles: null, maxSourceBytes: null, maxTotalSourceBytes: null };
  const unlimited = { AUDIT_MAX_FILES: '', AUDIT_MAX_SOURCE_BYTES: '', AUDIT_MAX_TOTAL_SOURCE_BYTES: '' };
  const result = runScope(JSON.stringify(empty), unlimited);
  assert.equal(result.status, 0, result.logs);
  assert.deepEqual(JSON.parse(result.output.trim().slice('plan='.length)), empty);
  assert.match(result.summary, /\| Provider audit attempts \| 0 \|/);
  assert.match(result.summary, /\| Raw source bytes \| 0 \|/);
  assert.deepEqual(JSON.parse(result.summary.match(/```json\n([\s\S]*?)\n```/)?.[1]), empty);
  const required = runScope(JSON.stringify({ ...empty, requireEligibleFiles: true }), { ...unlimited, AUDIT_REQUIRE_ELIGIBLE_FILES: 'true' });
  assert.notEqual(required.status, 0);
  assert.equal(required.output, '');
  assert.equal(required.summary, '');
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
    assert.equal(result.summary, '', label);
    assert.match(result.logs, /Scope plan verification failed:/, label);
    assert.doesNotMatch(result.logs, /do-not-echo/, label);
  }
});

test('scope gate explains reconciled policy rejections without publishing an accepted plan', () => {
  const overLimit = { ...plan, maxAuditFiles: 1, eligibleFiles: 2, skippedFiles: 1,
    skippedByReason: { removed: 0, unsupported: 1, excluded: 0 },
    byExtension: { '.sol': { eligibleFiles: 2 } }, scopeAccepted: false };
  const empty = { ...plan, eligibleFiles: 0, skippedFiles: 3, byExtension: {},
    skippedByReason: { removed: 0, unsupported: 1, excluded: 2 },
    requireEligibleFiles: true, scopeAccepted: false };
  for (const [label, rejected, overrides, guidance] of [
    ['file limit', overLimit, { AUDIT_MAX_FILES: '1' }, /Split the pull request/],
    ['empty scope', empty, { AUDIT_REQUIRE_ELIGIBLE_FILES: 'true' }, /Review the approved path filters/],
  ]) {
    const result = runScope(JSON.stringify({ ...rejected, unexpected: 'do-not-echo' }), {
      PREVIEW_OUTCOME: 'failure', ...overrides,
    });
    assert.notEqual(result.status, 0, label);
    assert.equal(result.output, '', label);
    assert.match(result.summary, /Reconciled rejected scope/, label);
    assert.doesNotMatch(result.summary, /Copy verified scope plan JSON|```json/, label);
    assert.match(result.summary, guidance, label);
    assert.match(result.summary, /No audit coverage/, label);
    assert.doesNotMatch(result.summary + result.logs, /do-not-echo/, label);
  }
});

test('scope gate never trusts inconsistent rejection evidence or a failed accepted preview', () => {
  const empty = { ...plan, eligibleFiles: 0, skippedFiles: 3, byExtension: {},
    skippedByReason: { removed: 0, unsupported: 1, excluded: 2 },
    requireEligibleFiles: true, scopeAccepted: false };
  for (const [label, candidate, overrides] of [
    ['failed accepted plan', plan, { PREVIEW_OUTCOME: 'failure' }],
    ['success rejected plan', empty, { AUDIT_REQUIRE_ELIGIBLE_FILES: 'true' }],
    ['stale rejection', { ...empty, headSha: baseSha }, { PREVIEW_OUTCOME: 'failure', AUDIT_REQUIRE_ELIGIBLE_FILES: 'true' }],
    ['contradictory rejection', { ...plan, scopeAccepted: false }, { PREVIEW_OUTCOME: 'failure' }],
    ['inconsistent counts', { ...empty, skippedFiles: 2 }, { PREVIEW_OUTCOME: 'failure', AUDIT_REQUIRE_ELIGIBLE_FILES: 'true' }],
    ['unknown outcome', plan, { PREVIEW_OUTCOME: 'skipped' }],
    ['missing outcome', plan, { PREVIEW_OUTCOME: '' }],
  ]) {
    const result = runScope(JSON.stringify(candidate), overrides);
    assert.notEqual(result.status, 0, label);
    assert.equal(result.output, '', label);
    assert.equal(result.summary, '', label);
  }
});
