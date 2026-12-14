// Offline consumer for the guarded workflow's schemaVersion 1 coverage evidence.
// Expected identity must come from trusted PR context, not the record itself.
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

try {
  const [expectedUrl, expectedHead, expectedBase, flag, rawLimits, outputFlag] = process.argv.slice(2);
  const queueJson = process.argv.length === 8 && outputFlag === '--review-queue-json';
  if (process.argv.length !== 5 && (flag !== '--expected-limits' || (process.argv.length !== 7 && !queueJson))) {
    fail('Usage: node verify-coverage-record.mjs PR_URL HEAD_SHA BASE_SHA [--expected-limits JSON [--review-queue-json]] < evidence.json');
  }
  const expectedLimits = flag ? parseExpectedLimits(rawLimits) : undefined;
  // The supported 3,000-report record fits comfortably within this input bound.
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 262144) fail('Evidence exceeds the input limit.');
    chunks.push(chunk);
  }
  let record;
  try { record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { fail('Malformed evidence JSON.'); }
  const result = verify(record, expectedUrl, expectedHead, expectedBase, expectedLimits);
  const policyResult = expectedLimits ? ' Recorded limits match trusted input.' : ' Recorded limits were not compared with trusted input.';
  if (queueJson) {
    // Project only verified identifiers, not arbitrary fields from the record.
    console.log(JSON.stringify({
      schemaVersion: 1, outcome: record.outcome, pullRequestUrl: expectedUrl,
      headSha: expectedHead, baseSha: expectedBase, reportedFiles: record.reportedFiles,
      trustedLimitsMatched: true, authenticityVerified: false, vulnerabilityStatus: 'not_assessed',
      reports: record.reportCommentIds.map(commentId => ({ commentId, url: expectedUrl + '#issuecomment-' + commentId })),
    }));
  } else {
    console.log(result + policyResult + ' Record checks are not a security pass or proof of authenticity.');
  }
} catch (error) {
  // Never emit raw record content, parse errors, credentials or provider text.
  console.error('Coverage record rejected: ' + (error instanceof RejectedRecord ? error.message : 'Unable to verify record.'));
  process.exitCode = 1;
}
