// Offline consumer for the guarded workflow's schemaVersion 1 coverage evidence.
// Expected identity must come from trusted PR context, not the record itself.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

class RejectedRecord extends Error {}
const fail = message => { throw new RejectedRecord(message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const count = value => integer(value) && value <= 3000;
const limit = value => value === null || (integer(value) && value > 0);
const sha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const extensions = new Set(['.sol', '.rs', '.go', '.ts', '.js', '.move', '.py']);
const numericLimits = ['maxAuditFiles', 'maxSourceBytes', 'maxTotalSourceBytes'];
const policyFields = [...numericLimits, 'requireEligibleFiles'];

const usage = 'Usage: node verify-coverage-record.mjs PR_URL HEAD_SHA BASE_SHA [--evidence-file PATH] [--expected-limits JSON | --expected-limits-file PATH] [--compare-scope-file PATH] [--review-queue-json | --review-queue-markdown | --scope-plan] (otherwise read evidence from stdin)';

function parseOptions(args) {
  const [expectedUrl, expectedHead, expectedBase, ...flags] = args;
  if (!expectedUrl || !expectedHead || !expectedBase) fail(usage);
  const options = { expectedUrl, expectedHead, expectedBase, queueJson: false, queueMarkdown: false, scopePlan: false };
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    if (flag === '--review-queue-json' || flag === '--review-queue-markdown' || flag === '--scope-plan') {
      if (options.queueJson || options.queueMarkdown || options.scopePlan) fail(usage);
      options.queueJson = flag === '--review-queue-json';
      options.queueMarkdown = flag === '--review-queue-markdown';
      options.scopePlan = flag === '--scope-plan';
      continue;
    }
    const key = flag === '--evidence-file' ? 'evidenceFile'
      : flag === '--expected-limits-file' ? 'limitsFile'
        : flag === '--compare-scope-file' ? 'compareScopeFile'
        : flag === '--expected-limits' ? 'rawLimits' : null;
    if (!key || Object.hasOwn(options, key)) fail(usage);
    const value = flags[++i];
    if (value === undefined || value.startsWith('--') || (key !== 'rawLimits' && !value)) fail(usage);
    options[key] = value;
  }
  const hasInline = Object.hasOwn(options, 'rawLimits');
  if ((hasInline && options.limitsFile) || (options.scopePlan && options.compareScopeFile)
      || ((options.queueJson || options.queueMarkdown || options.scopePlan || options.compareScopeFile) && !hasInline && !options.limitsFile)) fail(usage);
  return options;
}

async function readLocalFile(path, maxBytes, errorMessage) {
  // Read only a bounded regular file; recheck the byte limit even if it grows after stat.
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) fail(errorMessage);
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) fail(errorMessage);
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
  } catch {
    fail(errorMessage);
  } finally {
    if (handle) await handle.close();
  }
}

async function readEvidenceStdin() {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 262144) fail('Evidence exceeds the input limit.');
    chunks.push(chunk);
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
  catch { fail('Malformed evidence JSON.'); }
}

function parseExpectedLimits(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) fail('Invalid trusted limits.');
  let policy;
  try { policy = JSON.parse(raw); } catch { fail('Invalid trusted limits.'); }
  if (!object(policy) || Object.keys(policy).length !== policyFields.length
      || !policyFields.every(key => Object.hasOwn(policy, key))
      || !numericLimits.every(key => limit(policy[key]))
      || typeof policy.requireEligibleFiles !== 'boolean') fail('Invalid trusted limits.');
  return policy;
}

function validPrUrl(value) {
  try {
    const url = new URL(value);
    return url.href === value && /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(url.origin)
      && !url.username && !url.password && !url.search && !url.hash
      && /^\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/pull\/[1-9]\d*$/i.test(url.pathname)
      && Number.isSafeInteger(Number(url.pathname.split('/').at(-1)));
  } catch { return false; }
}

function verify(record, expectedUrl, expectedHead, expectedBase, expectedLimits) {
  if (!validPrUrl(expectedUrl) || !sha(expectedHead) || !sha(expectedBase)) fail('Invalid trusted PR context.');
  if (!object(record) || record.schemaVersion !== 1) fail('Unsupported or missing evidence schema.');
  if (record.pullRequestUrl !== expectedUrl || record.headSha !== expectedHead || record.baseSha !== expectedBase) {
    fail('Evidence does not match the trusted PR and revisions.');
  }
  if (!['changedFiles', 'eligibleFiles', 'skippedFiles', 'reportedFiles'].every(key => count(record[key]))
      || record.changedFiles !== record.eligibleFiles + record.skippedFiles
      || record.reportedFiles !== record.eligibleFiles) fail('Inconsistent coverage counts.');
  const skips = record.skippedByReason;
  const reasons = ['removed', 'unsupported', 'excluded'];
  if (!object(skips) || !reasons.every(key => count(skips[key]))
      || reasons.reduce((sum, key) => sum + skips[key], 0) !== record.skippedFiles) fail('Inconsistent skip counts.');
  if (!object(record.byExtension)) fail('Missing extension coverage.');
  const entries = Object.entries(record.byExtension);
  if (!entries.every(([key, value]) => extensions.has(key) && object(value)
      && count(value.eligibleFiles) && value.eligibleFiles > 0 && value.reportedFiles === value.eligibleFiles)
      || entries.reduce((sum, [, value]) => sum + value.eligibleFiles, 0) !== record.eligibleFiles) {
    fail('Inconsistent extension coverage.');
  }
  const limits = record.limits;
  if (!object(limits) || !numericLimits.every(key => limit(limits[key]))
      || typeof limits.requireEligibleFiles !== 'boolean'
      || (limits.maxAuditFiles !== null && record.eligibleFiles > limits.maxAuditFiles)) fail('Invalid recorded limits.');
  if (expectedLimits && !policyFields.every(key => limits[key] === expectedLimits[key])) {
    fail('Recorded limits do not match the trusted limits.');
  }
  const ids = record.reportCommentIds;
  if (!Array.isArray(ids) || ids.length !== record.reportedFiles || !ids.every(id => integer(id) && id > 0)
      || new Set(ids).size !== ids.length) fail('Invalid confirmed report IDs.');
  if (record.eligibleFiles === 0) {
    if (record.outcome !== 'no_eligible_files' || limits.requireEligibleFiles || record.providerUsage !== null) {
      fail('Inconsistent empty-scope outcome.');
    }
    return 'No eligible files; no audit performed.';
  }
  const usage = record.providerUsage;
  if (record.outcome !== 'reports_confirmed' || !object(usage) || usage.requestsAttempted !== record.reportedFiles
      || !integer(usage.sourceBytesAttempted) || usage.sourceByteLimit !== limits.maxTotalSourceBytes
      || (limits.maxSourceBytes !== null && BigInt(usage.sourceBytesAttempted) > BigInt(limits.maxSourceBytes) * BigInt(usage.requestsAttempted))) {
    fail('Inconsistent provider usage or outcome.');
  }
  if (usage.sourceByteLimit === null ? usage.remainingSourceBytes !== null
    : !integer(usage.remainingSourceBytes) || usage.sourceBytesAttempted > usage.sourceByteLimit
      || usage.remainingSourceBytes !== usage.sourceByteLimit - usage.sourceBytesAttempted) fail('Inconsistent cumulative budget.');
  return `${record.reportedFiles} confirmed report(s); review the findings.`;
}

function renderChecklist(record, url, head, base, scopeMatched = false) {
  // Only render independently checked identity and validated aggregate fields.
  const lines = [
    '# Offline audit review checklist', '',
    `Pull request: ${url}`, `Head: ${head}`, `Base: ${base}`, '',
    `Changed: ${record.changedFiles}; eligible: ${record.eligibleFiles}; skipped: ${record.skippedFiles}; confirmed reports: ${record.reportedFiles}`, '',
    'Recorded limits match the supplied trusted limits; authenticity and comment existence not verified.',
    'This is not a security pass or proof of human review. Keep the trusted originating workflow run separately.', '',
  ];
  if (scopeMatched) lines.push('Saved scope counts, skip reasons and extension counts match this coverage record; scope provenance is not verified.', '');
  if (record.eligibleFiles === 0) {
    lines.push('No eligible files; no audit performed. Review the intended scope if source was expected.');
  } else {
    lines.push('Review the evidence, impact, recommended fix and regression test in each report:', '',
      ...record.reportCommentIds.map(id => `- [ ] Review [report ${id}](${url}#issuecomment-${id})`));
  }
  return lines.join('\n');
}

function reviewScope(plan, expectedUrl, expectedHead, expectedBase, policy) {
  if (!validPrUrl(expectedUrl) || !sha(expectedHead) || !sha(expectedBase)) fail('Invalid trusted PR context.');
  if (!object(plan) || plan.headSha !== expectedHead || plan.baseSha !== expectedBase) {
    fail('Scope plan does not match the trusted revisions.');
  }
  if (!policyFields.every(key => Object.hasOwn(plan, key) && plan[key] === policy[key])) {
    fail('Scope plan does not match the trusted limits.');
  }
  const reasons = ['removed', 'unsupported', 'excluded'];
  if (!['changedFiles', 'eligibleFiles', 'skippedFiles'].every(key => count(plan[key]))
      || plan.changedFiles !== plan.eligibleFiles + plan.skippedFiles
      || !object(plan.skippedByReason) || !reasons.every(key => count(plan.skippedByReason[key]))
      || reasons.reduce((sum, key) => sum + plan.skippedByReason[key], 0) !== plan.skippedFiles
      || !object(plan.byExtension)) fail('Inconsistent scope counts.');
  const entries = Object.entries(plan.byExtension);
  if (!entries.every(([key, value]) => extensions.has(key) && object(value)
      && count(value.eligibleFiles) && value.eligibleFiles > 0)
      || entries.reduce((sum, [, value]) => sum + value.eligibleFiles, 0) !== plan.eligibleFiles) {
    fail('Inconsistent extension scope counts.');
  }
  if (plan.scopeAccepted !== true || (policy.requireEligibleFiles && plan.eligibleFiles === 0)
      || (policy.maxAuditFiles !== null && plan.eligibleFiles > policy.maxAuditFiles)) {
    fail('Scope was not accepted under the trusted policy.');
  }
  const perFile = policy.maxSourceBytes === null ? null : BigInt(policy.maxSourceBytes) * BigInt(plan.eligibleFiles);
  const total = policy.maxTotalSourceBytes === null ? null : BigInt(policy.maxTotalSourceBytes);
  const ceiling = plan.eligibleFiles === 0 ? 0n
    : perFile === null ? total : total === null || perFile < total ? perFile : total;
  return {
    schemaVersion: 1, kind: 'offline_scope_review', outcome: plan.eligibleFiles === 0 ? 'no_eligible_files' : 'scope_plan_matches',
    contextPullRequestUrl: expectedUrl, headSha: expectedHead, baseSha: expectedBase,
    changedFiles: plan.changedFiles, eligibleFiles: plan.eligibleFiles, skippedFiles: plan.skippedFiles,
    skippedByReason: Object.fromEntries(reasons.map(key => [key, plan.skippedByReason[key]])),
    byExtension: Object.fromEntries(entries.map(([key, value]) => [key, { eligibleFiles: value.eligibleFiles }])),
    limits: policy, trustedLimitsMatched: true, revisionsMatched: true,
    maxProviderAttempts: plan.eligibleFiles, maxRawSourceBytes: ceiling === null ? null : String(ceiling),
    pullRequestUrlVerified: false, authenticityVerified: false, pathFiltersVerified: false,
    sourceSizesVerified: false, auditCoverageVerified: false, providerAccessAuthorized: false,
  };
}

let scopeMode = false;
try {
  const { expectedUrl, expectedHead, expectedBase, queueJson, queueMarkdown, scopePlan, rawLimits, limitsFile, evidenceFile, compareScopeFile } = parseOptions(process.argv.slice(2));
  scopeMode = scopePlan;
  const expectedLimits = limitsFile
    ? parseExpectedLimits(await readLocalFile(limitsFile, 4096, 'Invalid trusted limits.'))
    : rawLimits !== undefined ? parseExpectedLimits(rawLimits) : undefined;
  // The supported 3,000-report record fits comfortably within this input bound.
  const evidenceText = evidenceFile
    ? await readLocalFile(evidenceFile, 262144, 'Unable to read valid evidence file within the input limit.')
    : await readEvidenceStdin();
  let record;
  try { record = JSON.parse(evidenceText); }
  catch { fail('Malformed evidence JSON.'); }
  if (scopePlan) {
    console.log(JSON.stringify(reviewScope(record, expectedUrl, expectedHead, expectedBase, expectedLimits)));
  } else {
    const result = verify(record, expectedUrl, expectedHead, expectedBase, expectedLimits);
    if (compareScopeFile) {
      let savedPlan;
      try { savedPlan = JSON.parse(await readLocalFile(compareScopeFile, 262144, 'Unable to read valid saved scope plan.')); }
      catch { fail('Unable to read valid saved scope plan.'); }
      const scope = reviewScope(savedPlan, expectedUrl, expectedHead, expectedBase, expectedLimits);
      if (!['changedFiles', 'eligibleFiles', 'skippedFiles'].every(key => scope[key] === record[key])
          || !['removed', 'unsupported', 'excluded'].every(key => scope.skippedByReason[key] === record.skippedByReason[key])
          || Object.keys(scope.byExtension).length !== Object.keys(record.byExtension).length
          || !Object.entries(scope.byExtension).every(([key, counts]) => record.byExtension[key]?.eligibleFiles === counts.eligibleFiles)) {
        fail('Saved scope plan and coverage record disagree on audit scope.');
      }
    }
    const policyResult = expectedLimits ? ' Recorded limits match trusted input.' : ' Recorded limits were not compared with trusted input.';
    if (queueJson) {
      // Project only verified identifiers, not arbitrary fields from the record.
      console.log(JSON.stringify({
        schemaVersion: 1, outcome: record.outcome, pullRequestUrl: expectedUrl,
        headSha: expectedHead, baseSha: expectedBase, reportedFiles: record.reportedFiles,
        trustedLimitsMatched: true, authenticityVerified: false, vulnerabilityStatus: 'not_assessed',
        ...(compareScopeFile ? { scopePlanMatched: true, scopeProvenanceVerified: false } : {}),
        reports: record.reportCommentIds.map(commentId => ({ commentId, url: expectedUrl + '#issuecomment-' + commentId })),
      }));
    } else if (queueMarkdown) {
      console.log(renderChecklist(record, expectedUrl, expectedHead, expectedBase, Boolean(compareScopeFile)));
    } else {
      const scopeResult = compareScopeFile ? ' Saved scope counts match coverage; scope provenance is not verified.' : '';
      console.log(result + policyResult + scopeResult + ' Record checks are not a security pass or proof of authenticity.');
    }
  }
} catch (error) {
  // Never emit raw record content, parse errors, credentials or provider text.
  console.error((scopeMode ? 'Scope plan rejected: ' : 'Coverage record rejected: ') + (error instanceof RejectedRecord ? error.message : 'Unable to verify record.'));
  process.exitCode = 1;
}
