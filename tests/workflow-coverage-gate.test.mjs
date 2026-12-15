import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const workflow = readFileSync(new URL('../examples/crypto-audit-with-preview.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const gate = workflow.split('\n  coverage:\n')[1] || '';
const script = gate.match(/^          node <<'AUDIT_COVERAGE_JS'\n([\s\S]*?)^          AUDIT_COVERAGE_JS$/m)?.[1];
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const counts = {
  headSha, baseSha, changedFiles: 4, eligibleFiles: 1, skippedFiles: 3,
  skippedByReason: { removed: 1, unsupported: 1, excluded: 1 },
};
const plan = {
  ...counts, requireEligibleFiles: false, scopeAccepted: true,
  maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144,
  byExtension: { '.sol': { eligibleFiles: 1 } },
};
const coverage = {
  ...counts, reportedFiles: 1, failedFiles: 0, reportCommentIds: [123],
  byExtension: { '.sol': { eligibleFiles: 1, reportedFiles: 1, failedFiles: 0 } },
  failedByStage: { preProvider: 0, provider: 0, publication: 0 },
  providerUsage: { requestsAttempted: 1, sourceBytesAttempted: 100, sourceByteLimit: 262144, remainingSourceBytes: 262044 },
};
const emptyPlan = {
  ...plan, eligibleFiles: 0, skippedFiles: 4,
  byExtension: {},
  skippedByReason: { removed: 1, unsupported: 2, excluded: 1 },
};

const recordVerifier = fileURLToPath(new URL('../examples/verify-coverage-record.mjs', import.meta.url));

function verifyRecord(raw, url = 'https://github.com/example/contracts/pull/42', head = headSha, base = baseSha, args = []) {
  const result = spawnSync(process.execPath, [recordVerifier, url, head, base, ...args], {
    input: raw, encoding: 'utf8', timeout: 5000, windowsHide: true,
    env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function runGate(overrides = {}) {
  assert.ok(script, 'The copy-ready workflow must include the executable coverage gate');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'crypto-audit-gate-'));
  const output = join(root, 'output');
  const summary = join(root, 'summary');
  writeFileSync(output, '', { flag: 'wx' });
  writeFileSync(summary, '', { flag: 'wx' });
  try {
    const result = spawnSync(process.execPath, ['-'], {
      input: script.replace(/^ {10}/gm, ''),
      env: {
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        EXPECTED_HEAD: headSha,
        EXPECTED_BASE: baseSha,
        AUDIT_ACCESS_ALLOWED: 'true',
        SCOPE_RESULT: 'success',
        AUDIT_RESULT: 'success',
        AUDIT_MAX_FILES: '25',
        AUDIT_MAX_SOURCE_BYTES: '65536',
        AUDIT_MAX_TOTAL_SOURCE_BYTES: '262144',
        AUDIT_REQUIRE_ELIGIBLE_FILES: 'false',
        AUDIT_PLAN: JSON.stringify(plan),
        AUDIT_COVERAGE: JSON.stringify(coverage),
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_REPOSITORY: 'example/contracts',
        EXPECTED_PR_NUMBER: '42',
        ...overrides,
      },
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    const rawOutputs = readFileSync(output, 'utf8');
    const lines = rawOutputs.split('\n');
    const reviewIndex = lines.find(line => line.startsWith('review-index='));
    const evidence = lines.find(line => line.startsWith('coverage-evidence='));
    return { status: result.status, output: result.stdout + result.stderr, rawOutputs, reviewIndex: reviewIndex ? reviewIndex + '\n' : '', evidence: evidence ? JSON.parse(evidence.slice('coverage-evidence='.length)) : undefined, summary: readFileSync(summary, 'utf8') };
  } finally {
    unlinkSync(output);
    unlinkSync(summary);
    rmdirSync(root);
  }
}

test('copy-ready workflow isolates superseded runs by workflow and PR and uses matching immutable action pins', () => {
  assert.match(workflow, /^concurrency:\n  group: ai-crypto-audit-\$\{\{ github\.workflow \}\}-pr-\$\{\{ github\.event\.pull_request\.number \}\}\n  cancel-in-progress: true$/m);
  const pins = [...workflow.matchAll(/uses: AKzar1el\/ai-crypto-auditor@([^\s]+)/g)].map(match => match[1]);
  assert.equal(pins.length, 2);
  assert.match(pins[0], /^[0-9a-f]{40}$/);
  assert.equal(pins[0], pins[1]);
});

test('copy-ready coverage gate runs regardless of dependency results and needs no credentials', () => {
  assert.match(workflow, /\n    outputs:\n      coverage: \$\{\{ steps\.audit\.outputs\.audit-coverage \}\}/);
  assert.match(gate, /name: Verify audit coverage/);
  assert.match(gate, /needs: \[scope, audit\]/);
  assert.match(gate, /if: \$\{\{ always\(\) \}\}/);
  assert.match(gate, /permissions: \{\}/);
  assert.match(gate, /review_index: \$\{\{ steps\.verify\.outputs\.review-index \}\}/);
  assert.match(gate, /coverage_evidence: \$\{\{ steps\.verify\.outputs\.coverage-evidence \}\}/);
  assert.match(gate, /- name: Verify scope and audit outputs\n        id: verify/);
  for (const [name, expression] of Object.entries({
    EXPECTED_HEAD: 'github.event.pull_request.head.sha',
    EXPECTED_BASE: 'github.event.pull_request.base.sha',
    EXPECTED_PR_NUMBER: 'github.event.pull_request.number',
    AUDIT_ACCESS_ALLOWED: "github.event.pull_request.head.repo.full_name == github.repository && github.actor != 'dependabot[bot]'",
    SCOPE_RESULT: 'needs.scope.result',
    AUDIT_RESULT: 'needs.audit.result',
    AUDIT_PLAN: 'needs.scope.outputs.plan',
    AUDIT_COVERAGE: 'needs.audit.outputs.coverage',
  })) {
    assert.ok(gate.includes(name + ': ${{ ' + expression + ' }}'), name);
  }
  assert.doesNotMatch(gate, /secrets\.|uses:|api-key:|github-token:/);
});

test('coverage gate accepts confirmed reports for every eligible file', () => {
  const result = runGate();
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /All eligible files received confirmed reports/);
  assert.match(result.output, /not a security pass/);
  assert.equal(result.reviewIndex, 'review-index=' + JSON.stringify({ headSha, baseSha, reportCommentIds: [123] }) + '\n');
  assert.match(result.summary, /Verified audit review handoff/);
  assert.match(result.summary, /not a security pass/i);
  assert.ok(result.summary.includes(headSha));
  assert.ok(result.summary.includes(baseSha));
  assert.ok(result.summary.includes('[Report 1](https://github.com/example/contracts/pull/42#issuecomment-123)'));
  assert.match(result.summary, /\| Changed files \| 4 \|/);
  assert.match(result.summary, /\| Eligible files \| 1 \|/);
  assert.match(result.summary, /\| Confirmed reports \| 1 \|/);
  assert.match(result.summary, /\| Skipped files \| 3 \|/);
  assert.match(result.summary, /\| Removed \| 1 \|/);
  assert.match(result.summary, /\| Unsupported \| 1 \|/);
  assert.match(result.summary, /\| Excluded \| 1 \|/);
  assert.match(result.summary, /\| \.sol \| 1 \| 1 \|/);
  assert.match(result.summary, /\| Provider requests attempted \| 1 \|/);
  assert.match(result.summary, /\| Source bytes attempted \| 100 \|/);
  assert.match(result.summary, /\| Remaining source-byte budget \| 262044 \|/);
  assert.match(result.summary, /not.*tokens.*cost/i);
  assert.deepEqual(result.evidence, {
    schemaVersion: 1, outcome: 'reports_confirmed', headSha, baseSha,
    pullRequestUrl: 'https://github.com/example/contracts/pull/42',
    changedFiles: 4, eligibleFiles: 1, skippedFiles: 3, reportedFiles: 1,
    skippedByReason: counts.skippedByReason,
    byExtension: { '.sol': { eligibleFiles: 1, reportedFiles: 1 } },
    limits: { maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144, requireEligibleFiles: false },
    providerUsage: coverage.providerUsage, reportCommentIds: [123],
  });
});

test('coverage gate accepts a verified zero-eligible plan with an intentionally skipped audit', () => {
  const result = runGate({
    AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '',
  });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /No eligible files; no audit performed/);
  assert.equal(result.reviewIndex, '');
  assert.deepEqual(result.evidence, {
    schemaVersion: 1, outcome: 'no_eligible_files', headSha, baseSha,
    pullRequestUrl: 'https://github.com/example/contracts/pull/42',
    changedFiles: 4, eligibleFiles: 0, skippedFiles: 4, reportedFiles: 0,
    skippedByReason: emptyPlan.skippedByReason, byExtension: {},
    limits: { maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144, requireEligibleFiles: false },
    providerUsage: null, reportCommentIds: [],
  });
  assert.match(result.summary, /No eligible files; no audit performed/);
  assert.doesNotMatch(result.summary, /#issuecomment-/);
  assert.match(result.summary, /\| Eligible files \| 0 \|/);
  assert.match(result.summary, /\| Skipped files \| 4 \|/);
  assert.match(result.summary, /\| Unsupported \| 2 \|/);
  assert.match(result.summary, /No provider usage recorded/);
  assert.doesNotMatch(result.summary, /Source bytes attempted|Remaining source-byte budget/);
});

test('coverage gate independently enforces the event provider access policy', () => {
  const withheld = runGate({ AUDIT_ACCESS_ALLOWED: 'false', AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' });
  assert.equal(withheld.status, 1, withheld.output);
  assert.match(withheld.summary, /intentionally withheld for fork or Dependabot PRs/);
  assert.match(withheld.summary, /separately authorized trusted audit workflow/);
  for (const overrides of [
    { AUDIT_ACCESS_ALLOWED: 'false' },
    { AUDIT_ACCESS_ALLOWED: 'false', AUDIT_RESULT: 'skipped' },
    { AUDIT_ACCESS_ALLOWED: 'false', AUDIT_RESULT: 'failure', AUDIT_COVERAGE: '' },
    { AUDIT_ACCESS_ALLOWED: 'false', AUDIT_PLAN: JSON.stringify(emptyPlan) },
  ]) {
    const result = runGate(overrides);
    assert.equal(result.status, 1, result.output);
    assert.match(result.summary, /contradicted the provider access policy/);
    assert.equal(result.rawOutputs, '');
    assert.doesNotMatch(result.summary, /Verified audit review handoff|#issuecomment-/);
  }
  for (const value of ['', 'PRIVATE_TEST_MARKER']) {
    const result = runGate({ AUDIT_ACCESS_ALLOWED: value });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /Missing or invalid provider access policy context/);
    assert.equal(result.rawOutputs, '');
    assert.doesNotMatch(result.output + result.summary, /PRIVATE_TEST_MARKER/);
  }
  assert.equal(withheld.rawOutputs, '');
  const empty = runGate({ AUDIT_ACCESS_ALLOWED: 'false', AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' });
  assert.equal(empty.status, 0, empty.output);
  assert.equal(empty.evidence.outcome, 'no_eligible_files');
  assert.equal(empty.reviewIndex, '');
});

test('coverage gate accepts a mixed-language scope regardless of extension order', () => {
  const mixedPlan = {
    ...plan, changedFiles: 6, eligibleFiles: 3,
    byExtension: { '.sol': { eligibleFiles: 2 }, '.py': { eligibleFiles: 1 } },
  };
  const mixedCoverage = {
    ...coverage, changedFiles: 6, eligibleFiles: 3, reportedFiles: 3, reportCommentIds: [123, 456, 789],
    providerUsage: { ...coverage.providerUsage, requestsAttempted: 3 },
    byExtension: {
      '.py': { eligibleFiles: 1, reportedFiles: 1, failedFiles: 0 },
      '.sol': { eligibleFiles: 2, reportedFiles: 2, failedFiles: 0 },
    },
  };
  const result = runGate({
    AUDIT_PLAN: JSON.stringify(mixedPlan), AUDIT_COVERAGE: JSON.stringify(mixedCoverage),
  });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.reviewIndex, 'review-index=' + JSON.stringify({ headSha, baseSha, reportCommentIds: [123, 456, 789] }) + '\n');
  assert.ok(result.summary.includes('[Report 3](https://github.com/example/contracts/pull/42#issuecomment-789)'));
  assert.match(result.summary, /\| \.py \| 1 \| 1 \|/);
  assert.match(result.summary, /\| \.sol \| 2 \| 2 \|/);
  const duplicate = runGate({ AUDIT_PLAN: JSON.stringify(mixedPlan), AUDIT_COVERAGE: JSON.stringify({ ...mixedCoverage, reportCommentIds: [123, 456, 123] }) });
  assert.equal(duplicate.status, 1, duplicate.output);
  assert.equal(duplicate.reviewIndex, '');
  assert.equal(duplicate.rawOutputs, '');
  assert.match(duplicate.summary, /Audit coverage not verified/);
  assert.match(duplicate.summary, /Confirmed report comment IDs were missing, invalid, duplicated or incomplete/);
  assert.doesNotMatch(duplicate.summary, /Verified audit review handoff|#issuecomment-/);
});

test('offline record verifier consumes actual gate records for reports and empty scope', () => {
  const confirmed = runGate();
  assert.equal(confirmed.status, 0, confirmed.output);
  const accepted = verifyRecord(JSON.stringify(confirmed.evidence));
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /1 confirmed report\(s\).*not a security pass/);
  const empty = runGate({ AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' });
  assert.equal(empty.status, 0, empty.output);
  const skipped = verifyRecord(JSON.stringify(empty.evidence));
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /No eligible files; no audit performed/);
  const enterprise = runGate({ GITHUB_SERVER_URL: 'https://github.example.invalid' });
  assert.equal(enterprise.status, 0, enterprise.output);
  assert.equal(verifyRecord(JSON.stringify(enterprise.evidence), 'https://github.example.invalid/example/contracts/pull/42').status, 0);
});

test('offline review compares independent saved scope against actual coverage before emitting a queue', () => {
  const demo = new URL('../examples/offline-review-demo/', import.meta.url);
  const fixture = JSON.parse(readFileSync(new URL('coverage-scope-plan.json', demo), 'utf8'));
  assert.deepEqual(fixture, plan);
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'crypto-audit-scope-compare-'));
  const scopeFile = join(root, 'saved scope.json');
  const policyFile = fileURLToPath(new URL('trusted-policy.json', demo));
  const compare = ['--compare-scope-file', scopeFile, '--expected-limits-file', policyFile];
  const url = 'https://github.com/example/contracts/pull/42';
  const confirmed = runGate();
  const empty = runGate({ AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' });
  assert.equal(confirmed.status, 0, confirmed.output);
  assert.equal(empty.status, 0, empty.output);
  writeFileSync(scopeFile, JSON.stringify(plan), { flag: 'wx' });
  try {
    for (const [saved, evidence] of [[plan, confirmed.evidence], [emptyPlan, empty.evidence]]) {
      writeFileSync(scopeFile, JSON.stringify(saved));
      const raw = JSON.stringify(evidence);
      const queue = verifyRecord(raw, url, headSha, baseSha, [...compare, '--review-queue-json']);
      assert.equal(queue.status, 0, queue.stderr);
      const parsed = JSON.parse(queue.stdout);
      assert.equal(parsed.scopePlanMatched, true);
      assert.equal(parsed.scopeProvenanceVerified, false);
      assert.equal(parsed.reports.length, evidence.reportedFiles);
      const checklist = verifyRecord(raw, url, headSha, baseSha, [...compare, '--review-queue-markdown']);
      assert.equal(checklist.status, 0, checklist.stderr);
      assert.match(checklist.stdout, /scope provenance is not verified/);
      const plain = verifyRecord(raw, url, headSha, baseSha, compare);
      assert.equal(plain.status, 0, plain.stderr);
      assert.match(plain.stdout, /Saved scope counts match coverage/);
    }
    const raw = JSON.stringify(confirmed.evidence);
    const disagreements = [
      { ...plan, changedFiles: 3, skippedFiles: 2, skippedByReason: { removed: 0, unsupported: 1, excluded: 1 } },
      { ...plan, skippedByReason: { removed: 0, unsupported: 2, excluded: 1 } },
      { ...plan, byExtension: { '.rs': { eligibleFiles: 1 } } },
      { ...plan, maxAuditFiles: 26 },
      { ...plan, scopeAccepted: false },
      { ...plan, headSha: 'c'.repeat(40) },
      emptyPlan,
    ];
    for (const saved of disagreements) {
      writeFileSync(scopeFile, JSON.stringify({ ...saved, ignored: 'DO_NOT_ECHO_PRIVATE_VALUE' }));
      for (const mode of ['--review-queue-json', '--review-queue-markdown']) {
        const rejected = verifyRecord(raw, url, headSha, baseSha, [...compare, mode]);
        assert.equal(rejected.status, 1, rejected.stderr);
        assert.equal(rejected.stdout, '');
        assert.doesNotMatch(rejected.stderr, /DO_NOT_ECHO_PRIVATE_VALUE/);
      }
    }
    writeFileSync(scopeFile, '{DO_NOT_ECHO_PRIVATE_VALUE');
    const malformed = verifyRecord(raw, url, headSha, baseSha, compare);
    assert.equal(malformed.status, 1);
    assert.equal(malformed.stdout, '');
    assert.doesNotMatch(malformed.stderr, /DO_NOT_ECHO_PRIVATE_VALUE/);
    for (const flags of [['--compare-scope-file', scopeFile], [...compare, '--scope-plan'], [...compare, '--compare-scope-file', scopeFile]]) {
      const rejected = verifyRecord(raw, url, headSha, baseSha, flags);
      assert.equal(rejected.status, 1);
      assert.equal(rejected.stdout, '');
    }
  } finally {
    unlinkSync(scopeFile);
    rmdirSync(root);
  }
});

test('copy-ready offline review demo matches the guarded gate and verifies both outcomes', () => {
  const demo = new URL('../examples/offline-review-demo/', import.meta.url);
  const policyFile = fileURLToPath(new URL('trusted-policy.json', demo));
  const url = 'https://github.example.invalid/example/contracts/pull/42';
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes(`node examples/verify-coverage-record.mjs ${url} ${headSha} ${baseSha} --evidence-file examples/offline-review-demo/confirmed-reports.json --expected-limits-file examples/offline-review-demo/trusted-policy.json --review-queue-json`));
  const scenarios = [
    ['confirmed-reports.json', 'reports_confirmed', {}, [{ commentId: 123, url: url + '#issuecomment-123' }]],
    ['no-eligible-files.json', 'no_eligible_files', { AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' }, []],
  ];
  for (const [file, outcome, overrides, reports] of scenarios) {
    const evidenceFile = fileURLToPath(new URL(file, demo));
    const evidence = JSON.parse(readFileSync(evidenceFile, 'utf8'));
    const result = runGate({ GITHUB_SERVER_URL: 'https://github.example.invalid', ...overrides });
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(evidence, result.evidence);
    const args = ['--evidence-file', evidenceFile, '--expected-limits-file', policyFile, '--review-queue-json'];
    const verified = verifyRecord('', url, headSha, baseSha, args);
    assert.equal(verified.status, 0, verified.stderr);
    const queue = JSON.parse(verified.stdout);
    assert.deepEqual(queue, {
      schemaVersion: 1, outcome, pullRequestUrl: url, headSha, baseSha,
      reportedFiles: reports.length, trustedLimitsMatched: true, authenticityVerified: false,
      vulnerabilityStatus: 'not_assessed', reports,
    });
    const rejected = verifyRecord('', url, 'c'.repeat(40), baseSha, args);
    assert.notEqual(rejected.status, 0);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /does not match the trusted PR and revisions/);
  }
});

test('review summary supplies the exact verified JSON for offline review without another job', () => {
  const policy = JSON.stringify({ maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144, requireEligibleFiles: false });
  for (const result of [runGate(), runGate({ AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' }),
    runGate({ GITHUB_SERVER_URL: 'https://github.example.invalid' })]) {
    assert.equal(result.status, 0, result.output);
    const raw = result.summary.match(/```json\n([\s\S]*?)\n```/)?.[1];
    assert.ok(raw, 'Copyable JSON missing');
    assert.deepEqual(JSON.parse(raw), result.evidence);
    const verified = verifyRecord(raw, result.evidence.pullRequestUrl, headSha, baseSha, ['--expected-limits', policy, '--review-queue-json']);
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(JSON.parse(verified.stdout).reportedFiles, result.evidence.reportedFiles);
  }
  const rejected = runGate({ AUDIT_ACCESS_ALLOWED: 'false' });
  assert.notEqual(rejected.status, 0);
  assert.doesNotMatch(rejected.summary, /```json/);
});

test('offline record verifier rejects malformed, mismatched and inconsistent evidence without echoing private data', () => {
  const result = runGate();
  assert.equal(result.status, 0, result.output);
  const record = result.evidence;
  const raw = JSON.stringify(record);
  const marker = 'PRIVATE_TEST_MARKER';
  const mutations = [
    { schemaVersion: 2 }, { outcome: 'no_eligible_files' }, { pullRequestUrl: null },
    { pullRequestUrl: 'https://github.com/example/contracts/pull/43' }, { headSha: 'c'.repeat(40) },
    { baseSha: 'c'.repeat(40) }, { reportedFiles: 0 }, { skippedByReason: { ...record.skippedByReason, excluded: 0 } },
    { byExtension: { '.sol': { eligibleFiles: 1, reportedFiles: 0 } } }, { reportCommentIds: [0] },
    { reportCommentIds: [] }, { limits: { ...record.limits, maxAuditFiles: 0 } },
    { providerUsage: { ...record.providerUsage, requestsAttempted: 2 } },
    { providerUsage: { ...record.providerUsage, remainingSourceBytes: 0 } },
    { providerUsage: { ...record.providerUsage, sourceBytesAttempted: 65537, remainingSourceBytes: 262144 - 65537 } },
  ];
  for (const input of ['', '{' + marker, ...mutations.map(fields => JSON.stringify({ ...record, ...fields, private: marker }))]) {
    const rejected = verifyRecord(input);
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /Coverage record rejected/);
    assert.doesNotMatch(rejected.stderr, /PRIVATE_TEST_MARKER/);
  }
  assert.equal(verifyRecord(raw, 'https://github.com/example/contracts/pull/43').status, 1);
  assert.equal(verifyRecord(raw, 'http://github.com/example/contracts/pull/42').status, 1);
  assert.equal(verifyRecord(raw, record.pullRequestUrl, 'c'.repeat(40)).status, 1);
  assert.equal(verifyRecord(raw, record.pullRequestUrl, headSha, 'c'.repeat(40)).status, 1);
  assert.equal(verifyRecord(' '.repeat(262145)).status, 1);
  const extra = verifyRecord(JSON.stringify({ ...record, private: marker }));
  assert.equal(extra.status, 0, extra.stderr);
  assert.doesNotMatch(extra.stdout + extra.stderr, /PRIVATE_TEST_MARKER/);
});

test('offline record verifier independently checks trusted numeric limits and eligibility policy', () => {
  const confirmed = runGate();
  assert.equal(confirmed.status, 0, confirmed.output);
  const record = confirmed.evidence;
  const raw = JSON.stringify(record);
  const trustedLimits = { maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144, requireEligibleFiles: false };
  const check = (input, policy) => verifyRecord(input, record.pullRequestUrl, headSha, baseSha, ['--expected-limits', policy]);
  const accepted = check(raw, JSON.stringify(trustedLimits));
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /Recorded limits match trusted input/);
  assert.match(verifyRecord(raw).stdout, /Recorded limits were not compared with trusted input/);
  for (const change of [{ maxAuditFiles: null }, { maxSourceBytes: 32768 }, { maxTotalSourceBytes: 131072 }, { requireEligibleFiles: true }]) {
    const mismatch = check(raw, JSON.stringify({ ...trustedLimits, ...change }));
    assert.equal(mismatch.status, 1, mismatch.stdout + mismatch.stderr);
    assert.equal(mismatch.stdout, '');
    assert.match(mismatch.stderr, /Recorded limits do not match the trusted limits/);
  }
  // Internally consistent evidence can still describe a different authorized policy.
  const relaxed = JSON.stringify({ ...record, limits: { ...record.limits, maxAuditFiles: null } });
  assert.equal(verifyRecord(relaxed).status, 0);
  assert.equal(check(relaxed, JSON.stringify(trustedLimits)).status, 1);
  const empty = runGate({ AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' });
  assert.equal(empty.status, 0, empty.output);
  assert.equal(check(JSON.stringify(empty.evidence), JSON.stringify(trustedLimits)).status, 0);
  assert.equal(check(JSON.stringify(empty.evidence), JSON.stringify({ ...trustedLimits, requireEligibleFiles: true })).status, 1);
  for (const invalid of ['', '{PRIVATE_POLICY_MARKER', 'null', '{}', JSON.stringify({ ...trustedLimits, maxAuditFiles: 0 }), JSON.stringify({ ...trustedLimits, requireEligibleFiles: 'false' }), JSON.stringify({ ...trustedLimits, private: 'PRIVATE_POLICY_MARKER' })]) {
    const rejected = check(raw, invalid);
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /Invalid trusted limits/);
    assert.doesNotMatch(rejected.stderr, /PRIVATE_POLICY_MARKER/);
  }
  assert.equal(verifyRecord(raw, record.pullRequestUrl, headSha, baseSha, ['--expected-limits']).status, 1);
  assert.equal(verifyRecord(raw, record.pullRequestUrl, headSha, baseSha, ['--other', '{}']).status, 1);
});

test('offline review queue JSON projects only validated report links and requires trusted policy', () => {
  const confirmed = runGate({ GITHUB_SERVER_URL: 'https://github.example.invalid' });
  assert.equal(confirmed.status, 0, confirmed.output);
  const record = confirmed.evidence;
  const policy = JSON.stringify({ maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144, requireEligibleFiles: false });
  const args = ['--expected-limits', policy, '--review-queue-json'];
  const check = (input, flags = args) => verifyRecord(JSON.stringify(input), record.pullRequestUrl, headSha, baseSha, flags);
  const accepted = check({ ...record, private: 'PRIVATE_QUEUE_MARKER' });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.deepEqual(JSON.parse(accepted.stdout), {
    schemaVersion: 1, outcome: 'reports_confirmed', pullRequestUrl: record.pullRequestUrl,
    headSha, baseSha, reportedFiles: 1, trustedLimitsMatched: true,
    authenticityVerified: false, vulnerabilityStatus: 'not_assessed',
    reports: [{ commentId: 123, url: record.pullRequestUrl + '#issuecomment-123' }],
  });
  assert.doesNotMatch(accepted.stdout + accepted.stderr, /PRIVATE_QUEUE_MARKER/);
  const empty = runGate({ GITHUB_SERVER_URL: 'https://github.example.invalid',
    AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' });
  assert.equal(empty.status, 0, empty.output);
  const skipped = check(empty.evidence);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.deepEqual(JSON.parse(skipped.stdout), {
    schemaVersion: 1, outcome: 'no_eligible_files', pullRequestUrl: record.pullRequestUrl,
    headSha, baseSha, reportedFiles: 0, trustedLimitsMatched: true,
    authenticityVerified: false, vulnerabilityStatus: 'not_assessed', reports: [],
  });
  for (const rejected of [
    check(record, ['--review-queue-json']),
    check(record, ['--expected-limits', policy, '--unknown']),
    check({ ...record, reportCommentIds: [0] }),
    check({ ...record, limits: { ...record.limits, maxAuditFiles: null } }),
  ]) {
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /Coverage record rejected/);
  }
});

test('offline Markdown review checklist uses verified scope, ordered links and independent policy', () => {
  const confirmed = runGate({ GITHUB_SERVER_URL: 'https://github.example.invalid' });
  assert.equal(confirmed.status, 0, confirmed.output);
  const record = confirmed.evidence;
  const policy = JSON.stringify(record.limits);
  const flags = ['--expected-limits', policy, '--review-queue-markdown'];
  const check = (input, args = flags) => verifyRecord(JSON.stringify(input), record.pullRequestUrl, headSha, baseSha, args);
  const result = check({ ...record, private: 'PRIVATE_CHECKLIST_MARKER', reportCommentIds: [123] });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /# Offline audit review checklist/);
  assert.ok(result.stdout.includes(`Head: ${headSha}`));
  assert.ok(result.stdout.includes(`Base: ${baseSha}`));
  assert.match(result.stdout, /Changed: 4; eligible: 1; skipped: 3; confirmed reports: 1/);
  assert.ok(result.stdout.includes(`- [ ] Review [report 123](${record.pullRequestUrl}#issuecomment-123)`));
  assert.match(result.stdout, /authenticity and comment existence not verified/i);
  assert.match(result.stdout, /not a security pass/i);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_CHECKLIST_MARKER/);

  const two = { ...record, changedFiles: 5, eligibleFiles: 2, reportedFiles: 2,
    byExtension: { '.sol': { eligibleFiles: 2, reportedFiles: 2 } },
    reportCommentIds: [456, 123], providerUsage: { ...record.providerUsage, requestsAttempted: 2 } };
  const ordered = check(two);
  assert.equal(ordered.status, 0, ordered.stderr);
  assert.ok(ordered.stdout.indexOf('#issuecomment-456') < ordered.stdout.indexOf('#issuecomment-123'));

  const empty = runGate({ GITHUB_SERVER_URL: 'https://github.example.invalid',
    AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' });
  assert.equal(empty.status, 0, empty.output);
  const skipped = check(empty.evidence);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /No eligible files; no audit performed/);
  assert.doesNotMatch(skipped.stdout, /#issuecomment-|\[ \] Review \[report/);

  for (const rejected of [
    check(record, ['--review-queue-markdown']),
    check(record, [...flags, '--review-queue-json']),
    check(record, [...flags, '--review-queue-markdown']),
    check({ ...record, reportCommentIds: [0] }),
    check({ ...record, limits: { ...record.limits, maxAuditFiles: null } }),
  ]) {
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /Coverage record rejected/);
  }
});

test('offline review queue accepts local evidence and trusted policy files without shell redirection', () => {
  const confirmed = runGate();
  assert.equal(confirmed.status, 0, confirmed.output);
  const record = confirmed.evidence;
  const policy = { maxAuditFiles: 25, maxSourceBytes: 65536, maxTotalSourceBytes: 262144, requireEligibleFiles: false };
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'crypto-audit-files-'));
  const evidenceFile = join(root, 'audit evidence.json');
  const policyFile = join(root, 'trusted policy.json');
  const marker = 'PRIVATE_FILE_MARKER';
  writeFileSync(evidenceFile, JSON.stringify({ ...record, private: marker }), { flag: 'wx' });
  writeFileSync(policyFile, JSON.stringify(policy), { flag: 'wx' });
  const args = ['--evidence-file', evidenceFile, '--expected-limits-file', policyFile, '--review-queue-json'];
  const run = (flags = args, input = '') => verifyRecord(input, record.pullRequestUrl, headSha, baseSha, flags);
  const reject = result => {
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Coverage record rejected/);
    assert.doesNotMatch(result.stderr, /PRIVATE_FILE_MARKER/);
  };
  try {
    const accepted = run();
    assert.equal(accepted.status, 0, accepted.stderr);
    const previous = verifyRecord(JSON.stringify(record), record.pullRequestUrl, headSha, baseSha,
      ['--expected-limits', JSON.stringify(policy), '--review-queue-json']);
    assert.equal(previous.status, 0, previous.stderr);
    assert.deepEqual(JSON.parse(accepted.stdout), JSON.parse(previous.stdout));
    assert.doesNotMatch(accepted.stdout + accepted.stderr, /PRIVATE_FILE_MARKER/);
    assert.equal(run(['--evidence-file', evidenceFile]).status, 0);
    assert.equal(run(['--expected-limits-file', policyFile], JSON.stringify(record)).status, 0);
    reject(run(['--evidence-file']));
    reject(run(['--evidence-file', evidenceFile, '--evidence-file', evidenceFile]));
    reject(run([...args, '--expected-limits', JSON.stringify(policy)]));
    reject(run(['--evidence-file', evidenceFile, '--review-queue-json']));
    reject(run(['--evidence-file', join(root, marker)]));
    reject(run(['--evidence-file', root]));
    writeFileSync(policyFile, JSON.stringify({ ...policy, maxAuditFiles: 24 }));
    reject(run());
    writeFileSync(policyFile, ' '.repeat(4097));
    reject(run());
    writeFileSync(policyFile, Buffer.from([0xff]));
    reject(run());
    writeFileSync(policyFile, JSON.stringify(policy));
    writeFileSync(evidenceFile, ' '.repeat(262145));
    reject(run());
    writeFileSync(evidenceFile, Buffer.from([0xff]));
    reject(run());
  } finally {
    unlinkSync(evidenceFile);
    unlinkSync(policyFile);
    rmdirSync(root);
  }
});

test('review handoff uses the configured HTTPS enterprise origin', () => {
  const result = runGate({ GITHUB_SERVER_URL: 'https://git.example.test:8443' });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.evidence.pullRequestUrl, 'https://git.example.test:8443/example/contracts/pull/42');
  assert.ok(result.summary.includes('https://git.example.test:8443/example/contracts/pull/42#issuecomment-123'));
});

test('unsafe link context omits navigation without invalidating the verified index', () => {
  for (const overrides of [
    { GITHUB_SERVER_URL: 'https://github.com@evil.example' },
    { GITHUB_REPOSITORY: 'example/contracts)\n# injected' },
    { EXPECTED_PR_NUMBER: '42#injected' },
  ]) {
    const result = runGate(overrides);
    assert.equal(result.status, 0, result.output);
    assert.match(result.reviewIndex, /reportCommentIds/);
    assert.equal(result.evidence.pullRequestUrl, null);
    assert.doesNotMatch(result.summary, /```json/);
    assert.doesNotMatch(result.rawOutputs, /evil\.example|injected/);
    assert.match(result.summary, /Review links unavailable/);
    assert.doesNotMatch(result.summary, /#issuecomment-|evil\.example|injected/);
  }
});

test('missing PR context preserves coverage but never fabricates an audit record identity', () => {
  for (const overrides of [
    { GITHUB_SERVER_URL: '' },
    { GITHUB_REPOSITORY: '' },
    { EXPECTED_PR_NUMBER: '' },
  ]) {
    const result = runGate(overrides);
    assert.equal(result.status, 0, result.output);
    assert.equal(result.evidence.pullRequestUrl, null);
  }
});

test('review handoff remains optional when the summary file is unavailable', () => {
  const result = runGate({ GITHUB_STEP_SUMMARY: '' });
  assert.equal(result.status, 0, result.output);
  assert.match(result.reviewIndex, /reportCommentIds/);
  assert.equal(result.summary, '');
});

test('review handoff bounds navigation while preserving the complete verified index', () => {
  const ids = Array.from({ length: 201 }, (_, i) => i + 1);
  const largePlan = {
    ...plan, changedFiles: 204, eligibleFiles: 201, maxAuditFiles: 300,
    byExtension: { '.sol': { eligibleFiles: 201 } },
  };
  const largeCoverage = {
    ...coverage, changedFiles: 204, eligibleFiles: 201, reportedFiles: 201, reportCommentIds: ids,
    byExtension: { '.sol': { eligibleFiles: 201, reportedFiles: 201, failedFiles: 0 } },
    providerUsage: { ...coverage.providerUsage, requestsAttempted: 201 },
  };
  const result = runGate({ AUDIT_MAX_FILES: '300', AUDIT_PLAN: JSON.stringify(largePlan), AUDIT_COVERAGE: JSON.stringify(largeCoverage) });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.reviewIndex, 'review-index=' + JSON.stringify({ headSha, baseSha, reportCommentIds: ids }) + '\n');
  assert.deepEqual(result.evidence.reportCommentIds, ids);
  assert.equal((result.summary.match(/#issuecomment-/g) || []).length, 200);
  assert.match(result.summary, /Showing the first 200 of 201 reports/);
  assert.doesNotMatch(result.summary, /#issuecomment-201\)/);
  assert.doesNotMatch(result.summary, /```json/);
});

test('coverage gate accepts an exactly exhausted cumulative budget', () => {
  const usage = { ...coverage.providerUsage, sourceBytesAttempted: 262144, remainingSourceBytes: 0 };
  const result = runGate({
    AUDIT_MAX_SOURCE_BYTES: '262144',
    AUDIT_PLAN: JSON.stringify({ ...plan, maxSourceBytes: 262144 }),
    AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: usage }),
  });
  assert.equal(result.status, 0, result.output);
});

test('coverage gate accepts an explicitly unlimited cumulative budget', () => {
  const usage = { ...coverage.providerUsage, sourceByteLimit: null, remainingSourceBytes: null };
  const result = runGate({
    AUDIT_MAX_TOTAL_SOURCE_BYTES: '',
    AUDIT_PLAN: JSON.stringify({ ...plan, maxTotalSourceBytes: null }),
    AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: usage }),
  });
  assert.equal(result.status, 0, result.output);
  assert.match(result.summary, /\| Cumulative source-byte limit \| Not configured \|/);
  assert.match(result.summary, /\| Remaining source-byte budget \| Not configured \|/);
});

test('coverage gate accepts a provider attempt for a verified zero-byte source', () => {
  const usage = { ...coverage.providerUsage, sourceBytesAttempted: 0, remainingSourceBytes: 262144 };
  const result = runGate({ AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: usage }) });
  assert.equal(result.status, 0, result.output);
});

test('coverage gate accepts matching unlimited file limits and required eligibility', () => {
  const result = runGate({
    AUDIT_MAX_FILES: '', AUDIT_MAX_SOURCE_BYTES: '', AUDIT_REQUIRE_ELIGIBLE_FILES: 'true',
    AUDIT_PLAN: JSON.stringify({ ...plan, maxAuditFiles: null, maxSourceBytes: null, requireEligibleFiles: true }),
  });
  assert.equal(result.status, 0, result.output);
});

test('coverage evidence projects only validated aggregate fields, not unknown action data', () => {
  const marker = 'PRIVATE_TEST_MARKER';
  const result = runGate({
    AUDIT_PLAN: JSON.stringify({ ...plan, source: marker, pullRequestUrl: marker, skippedByReason: { ...counts.skippedByReason, private: marker }, byExtension: { '.sol': { eligibleFiles: 1, filename: marker } } }),
    AUDIT_COVERAGE: JSON.stringify({ ...coverage, body: marker, pullRequestUrl: marker, providerUsage: { ...coverage.providerUsage, private: marker } }),
  });
  assert.equal(result.status, 0, result.output);
  assert.ok(result.evidence);
  assert.doesNotMatch(result.rawOutputs + result.summary, /PRIVATE_TEST_MARKER/);
  assert.equal(result.evidence.pullRequestUrl, 'https://github.com/example/contracts/pull/42');
  assert.deepEqual(result.evidence.skippedByReason, counts.skippedByReason);
  assert.deepEqual(result.evidence.providerUsage, coverage.providerUsage);
});

const rejected = [
  ['scope file limit differs from configuration', { AUDIT_PLAN: JSON.stringify({ ...plan, maxAuditFiles: 99 }) }],
  ['scope per-file byte limit differs from configuration', { AUDIT_PLAN: JSON.stringify({ ...plan, maxSourceBytes: null }) }],
  ['scope eligibility policy differs from configuration', { AUDIT_REQUIRE_ELIGIBLE_FILES: 'true' }],
  ['zero scope contradicts required eligibility', { AUDIT_REQUIRE_ELIGIBLE_FILES: 'true', AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' }],
  ['accepted scope exceeds configured file limit', { AUDIT_MAX_FILES: '1', AUDIT_PLAN: JSON.stringify({ ...plan, maxAuditFiles: 1, changedFiles: 5, eligibleFiles: 2, byExtension: { '.sol': { eligibleFiles: 2 } } }), AUDIT_COVERAGE: JSON.stringify({ ...coverage, changedFiles: 5, eligibleFiles: 2, reportedFiles: 2, reportCommentIds: [123, 124], byExtension: { '.sol': { eligibleFiles: 2, reportedFiles: 2, failedFiles: 0 } }, providerUsage: { ...coverage.providerUsage, requestsAttempted: 2 } }) }],
  ['provider aggregate cannot fit within the per-file byte limit', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: { ...coverage.providerUsage, sourceBytesAttempted: 65537, remainingSourceBytes: 196607 } }) }],
  ['invalid configured file limit', { AUDIT_MAX_FILES: '0' }],
  ['invalid configured per-file byte limit', { AUDIT_MAX_SOURCE_BYTES: ' ' }],
  ['invalid configured eligibility policy', { AUDIT_REQUIRE_ELIGIBLE_FILES: 'yes' }],
  ['unavailable review index output file', { GITHUB_OUTPUT: '' }],
  ['unavailable evidence output file on zero scope', { GITHUB_OUTPUT: '', AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' }],
  ['missing report index', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, reportCommentIds: undefined }) }],
  ['report index count mismatch', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, reportCommentIds: [] }) }],
  ['non-numeric report ID', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, reportCommentIds: ['123'] }) }],
  ['zero report ID', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, reportCommentIds: [0] }) }],
  ['unsafe report ID', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, reportCommentIds: [Number.MAX_SAFE_INTEGER + 1] }) }],
  ['missing provider usage evidence', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: undefined }) }],
  ['non-object provider usage evidence', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: [] }) }],
  ['provider request count differs from confirmed reports', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: { ...coverage.providerUsage, requestsAttempted: 0 } }) }],
  ['provider source bytes exceed configured budget', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: { ...coverage.providerUsage, sourceBytesAttempted: 262145, remainingSourceBytes: -1 } }) }],
  ['negative provider source bytes', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: { ...coverage.providerUsage, sourceBytesAttempted: -1, remainingSourceBytes: 262145 } }) }],
  ['fractional provider source bytes', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: { ...coverage.providerUsage, sourceBytesAttempted: 0.5, remainingSourceBytes: 262143.5 } }) }],
  ['provider budget differs from configured limit', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: { ...coverage.providerUsage, sourceByteLimit: 1000, remainingSourceBytes: 900 } }) }],
  ['provider remaining budget does not reconcile', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: { ...coverage.providerUsage, remainingSourceBytes: 262045 } }) }],
  ['scope and coverage agree on a different limit', { AUDIT_PLAN: JSON.stringify({ ...plan, maxTotalSourceBytes: 1000 }), AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: { ...coverage.providerUsage, sourceByteLimit: 1000, remainingSourceBytes: 900 } }) }],
  ['unlimited budget has non-null remaining evidence', { AUDIT_MAX_TOTAL_SOURCE_BYTES: '', AUDIT_PLAN: JSON.stringify({ ...plan, maxTotalSourceBytes: null }), AUDIT_COVERAGE: JSON.stringify({ ...coverage, providerUsage: { ...coverage.providerUsage, sourceByteLimit: null, remainingSourceBytes: 0 } }) }],
  ['invalid configured budget', { AUDIT_MAX_TOTAL_SOURCE_BYTES: ' ' }],
  ['zero scope with a different configured budget', { AUDIT_PLAN: JSON.stringify({ ...emptyPlan, maxTotalSourceBytes: null }), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' }],
  ['missing plan extension counts', { AUDIT_PLAN: JSON.stringify({ ...plan, byExtension: undefined }) }],
  ['array plan extension counts', { AUDIT_PLAN: JSON.stringify({ ...plan, byExtension: [] }) }],
  ['unknown plan extension', { AUDIT_PLAN: JSON.stringify({ ...plan, byExtension: { '.txt': { eligibleFiles: 1 } } }) }],
  ['zero plan extension count', { AUDIT_PLAN: JSON.stringify({ ...plan, byExtension: { ...plan.byExtension, '.py': { eligibleFiles: 0 } } }) }],
  ['plan extension total mismatch', { AUDIT_PLAN: JSON.stringify({ ...plan, byExtension: { '.sol': { eligibleFiles: 2 } } }) }],
  ['nonempty extension counts for zero scope', { AUDIT_PLAN: JSON.stringify({ ...emptyPlan, byExtension: plan.byExtension }), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' }],
  ['missing coverage extension counts', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, byExtension: undefined }) }],
  ['different coverage extension despite matching totals', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, byExtension: { '.py': { eligibleFiles: 1, reportedFiles: 1, failedFiles: 0 } } }) }],
  ['coverage extension report count mismatch', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, byExtension: { '.sol': { eligibleFiles: 1, reportedFiles: 0, failedFiles: 1 } } }) }],
  ['coverage extension count mismatch', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, byExtension: { '.sol': { eligibleFiles: 2, reportedFiles: 2, failedFiles: 0 } } }) }],
  ['extra zero-count coverage extension', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, byExtension: { ...coverage.byExtension, '.rs': { eligibleFiles: 0, reportedFiles: 0, failedFiles: 0 } } }) }],
  ['failed scope job', { SCOPE_RESULT: 'failure' }],
  ['cancelled scope job', { SCOPE_RESULT: 'cancelled' }],
  ['missing plan', { AUDIT_PLAN: '' }],
  ['malformed plan', { AUDIT_PLAN: '{' }],
  ['rejected scope', { AUDIT_PLAN: JSON.stringify({ ...plan, scopeAccepted: false }) }],
  ['plan revision differs from event', { AUDIT_PLAN: JSON.stringify({ ...plan, headSha: 'c'.repeat(40) }) }],
  ['plan count mismatch', { AUDIT_PLAN: JSON.stringify({ ...plan, changedFiles: 5 }) }],
  ['skipped eligible audit', { AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' }],
  ['cancelled eligible audit', { AUDIT_RESULT: 'cancelled' }],
  ['failed eligible audit', { AUDIT_RESULT: 'failure' }],
  ['missing coverage on success', { AUDIT_COVERAGE: '' }],
  ['malformed coverage on success', { AUDIT_COVERAGE: '[]' }],
  ['coverage head differs from plan', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, headSha: 'c'.repeat(40) }) }],
  ['coverage base differs from plan', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, baseSha: 'c'.repeat(40) }) }],
  ['coverage count differs from plan', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, eligibleFiles: 0, skippedFiles: 4, reportedFiles: 0, skippedByReason: emptyPlan.skippedByReason }) }],
  ['coverage skip reasons differ from plan', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, skippedByReason: { removed: 2, unsupported: 0, excluded: 1 } }) }],
  ['partial coverage on success', { AUDIT_COVERAGE: JSON.stringify({ ...coverage, reportedFiles: 0, failedFiles: 1 }) }],
  ['required empty scope', { AUDIT_PLAN: JSON.stringify({ ...emptyPlan, requireEligibleFiles: true }), AUDIT_RESULT: 'skipped', AUDIT_COVERAGE: '' }],
  ['unexpected coverage for skipped zero scope', { AUDIT_PLAN: JSON.stringify(emptyPlan), AUDIT_RESULT: 'skipped' }],
];
for (const [name, overrides] of rejected) {
  test('coverage gate rejects ' + name, () => {
    const result = runGate(overrides);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /Audit coverage gate failed:/);
    assert.equal(result.reviewIndex, '');
    assert.equal(result.rawOutputs, '');
    assert.match(result.summary, /Audit coverage not verified/);
    const reason = result.output.match(/Audit coverage gate failed: ([^\r\n]+)/)[1];
    assert.ok(result.summary.includes(reason));
    assert.match(result.summary, /Next step:/);
    assert.match(result.summary, /not a security pass/i);
    assert.doesNotMatch(result.summary, /Verified audit review handoff|#issuecomment-/);
  });
}

test('failure summary guides the reviewer to the relevant job without exposing raw inputs', () => {
  const marker = 'PRIVATE_TEST_MARKER';
  const scope = runGate({ SCOPE_RESULT: 'failure', AUDIT_PLAN: marker });
  assert.equal(scope.status, 1, scope.output);
  assert.match(scope.summary, /Open the scope job/);
  const audit = runGate({ AUDIT_RESULT: 'failure', AUDIT_COVERAGE: marker });
  assert.equal(audit.status, 1, audit.output);
  assert.match(audit.summary, /Open the audit job/);
  const malformed = runGate({ AUDIT_COVERAGE: marker });
  assert.equal(malformed.status, 1, malformed.output);
  for (const result of [scope, audit, malformed]) {
    assert.equal(result.reviewIndex, '');
    assert.doesNotMatch(result.summary + result.output, /PRIVATE_TEST_MARKER/);
  }
});

test('unavailable failure summary never changes rejection or publishes a review index', () => {
  for (const summaryFile of ['', '.']) {
    const result = runGate({ GITHUB_STEP_SUMMARY: summaryFile, AUDIT_RESULT: 'failure' });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /Audit coverage gate failed:/);
    assert.equal(result.reviewIndex, '');
    assert.equal(result.summary, '');
    if (summaryFile) assert.match(result.output, /Unable to write the coverage failure summary/);
  }
});

test('failed audit gate reconciles partial diagnostics without certifying coverage', () => {
  const partialPlan = {
    ...plan, changedFiles: 7, eligibleFiles: 4,
    byExtension: { '.sol': { eligibleFiles: 2 }, '.py': { eligibleFiles: 2 } },
  };
  const partialCoverage = {
    ...coverage, changedFiles: 7, eligibleFiles: 4, failedFiles: 3,
    byExtension: {
      '.sol': { eligibleFiles: 2, reportedFiles: 1, failedFiles: 1 },
      '.py': { eligibleFiles: 2, reportedFiles: 0, failedFiles: 2 },
    },
    failedByStage: { preProvider: 1, provider: 1, publication: 1 },
    providerUsage: { ...coverage.providerUsage, requestsAttempted: 3, sourceBytesAttempted: 200, remainingSourceBytes: 261944 },
    privateText: 'PRIVATE_DIAGNOSTIC_MARKER',
  };
  const overrides = { AUDIT_RESULT: 'failure', AUDIT_PLAN: JSON.stringify(partialPlan) };
  const result = runGate({ ...overrides, AUDIT_COVERAGE: JSON.stringify(partialCoverage) });
  assert.equal(result.status, 1, result.output);
  assert.equal(result.rawOutputs, '');
  assert.match(result.summary, /Reconciled partial diagnostics/);
  assert.match(result.summary, /\| Confirmed reports \| 1 \|/);
  assert.match(result.summary, /\| Failed before provider attempt \| 1 \|/);
  assert.match(result.summary, /\| Failed at provider response \| 1 \|/);
  assert.match(result.summary, /\| Failed at report publication \| 1 \|/);
  assert.match(result.summary, /\| Provider requests attempted \| 3 \|/);
  assert.match(result.summary, /\| Cumulative source-byte limit \| 262144 \|/);
  assert.match(result.summary, /\| Remaining source-byte budget \| 261944 \|/);
  assert.match(result.summary, /\| \.sol \| 2 \| 1 \| 1 \|/);
  assert.match(result.summary, /\| \.py \| 2 \| 0 \| 2 \|/);
  assert.match(result.summary, /inspect existing PR comments/i);
  assert.doesNotMatch(result.summary + result.output, /PRIVATE_DIAGNOSTIC_MARKER|Verified audit review handoff|#issuecomment-/);

  const inconsistent = [
    { ...partialCoverage, headSha: 'c'.repeat(40) },
    { ...partialCoverage, failedByStage: { ...partialCoverage.failedByStage, provider: 2 } },
    { ...partialCoverage, byExtension: { '.sol': { eligibleFiles: 2, reportedFiles: 0, failedFiles: 2 }, '.py': { eligibleFiles: 2, reportedFiles: 0, failedFiles: 2 } } },
    { ...partialCoverage, reportCommentIds: [0] },
    { ...partialCoverage, providerUsage: { ...partialCoverage.providerUsage, requestsAttempted: 2 } },
    { ...partialCoverage, providerUsage: { ...partialCoverage.providerUsage, remainingSourceBytes: 1 } },
  ];
  for (const invalid of inconsistent) {
    const rejected = runGate({ ...overrides, AUDIT_COVERAGE: JSON.stringify(invalid) });
    assert.equal(rejected.status, 1, rejected.output);
    assert.equal(rejected.rawOutputs, '');
    assert.doesNotMatch(rejected.summary + rejected.output, /Reconciled partial diagnostics|Partial coverage by extension|Remaining source-byte budget|PRIVATE_DIAGNOSTIC_MARKER/);
  }
  for (const status of ['cancelled', 'skipped', 'success']) {
    const rejected = runGate({ ...overrides, AUDIT_RESULT: status, AUDIT_COVERAGE: JSON.stringify(partialCoverage) });
    assert.equal(rejected.status, 1, rejected.output);
    assert.equal(rejected.rawOutputs, '');
    assert.doesNotMatch(rejected.summary, /Reconciled partial diagnostics/);
  }
});

test('partial diagnostics distinguish pre-provider failures from attempted disclosure', () => {
  const failed = {
    ...coverage, reportedFiles: 0, failedFiles: 1, reportCommentIds: [],
    byExtension: { '.sol': { eligibleFiles: 1, reportedFiles: 0, failedFiles: 1 } },
    failedByStage: { preProvider: 1, provider: 0, publication: 0 },
    providerUsage: { requestsAttempted: 0, sourceBytesAttempted: 0, sourceByteLimit: null, remainingSourceBytes: null },
  };
  const overrides = {
    AUDIT_RESULT: 'failure', AUDIT_MAX_SOURCE_BYTES: '', AUDIT_MAX_TOTAL_SOURCE_BYTES: '',
    AUDIT_PLAN: JSON.stringify({ ...plan, maxSourceBytes: null, maxTotalSourceBytes: null }),
  };
  const result = runGate({ ...overrides, AUDIT_COVERAGE: JSON.stringify(failed) });
  assert.equal(result.status, 1, result.output);
  assert.equal(result.rawOutputs, '');
  assert.match(result.summary, /Reconciled partial diagnostics/);
  assert.match(result.summary, /\| Provider requests attempted \| 0 \|/);
  assert.match(result.summary, /\| Cumulative source-byte limit \| Not configured \|/);
  assert.match(result.summary, /\| Remaining source-byte budget \| Not configured \|/);
  assert.match(result.summary, /\| \.sol \| 1 \| 0 \| 1 \|/);
  assert.doesNotMatch(result.summary, /- Provider:|- Publication:/);
  const invalid = runGate({ ...overrides, AUDIT_COVERAGE: JSON.stringify({ ...failed, providerUsage: { ...failed.providerUsage, sourceBytesAttempted: 1 } }) });
  assert.equal(invalid.status, 1, invalid.output);
  assert.equal(invalid.rawOutputs, '');
  assert.doesNotMatch(invalid.summary, /Reconciled partial diagnostics/);
});
