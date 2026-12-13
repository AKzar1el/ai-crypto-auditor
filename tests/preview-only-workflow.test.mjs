import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  assert.match(preview, /if: steps\.preview\.outputs\.audit-plan == ''\n        run: exit 1/);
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
