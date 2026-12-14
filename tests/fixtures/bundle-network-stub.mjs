import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Socket } from 'node:net';

const calls = [];
process.on('exit', () => console.log('SMOKE_CALLS=' + JSON.stringify(calls)));

const repoPath = '/api/v3/repos/example/audit';
const head = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const code = 'contract Vault {}';
const filename = 'contracts/approved/Vault.sol';
const sha = createHash('sha1').update('blob ' + Buffer.byteLength(code) + '\0').update(code).digest('hex');
const files = [
  { filename, status: 'modified', sha },
  { filename: 'contracts/approved/Generated.sol', status: 'added', sha },
  { filename: 'docs/README.md', status: 'modified' },
  { filename: 'contracts/Old.sol', status: 'removed' },
];
const report = '## LOW\nSynthetic audit finding';

// The bundled Actions SDK uses its own undici fetch, not globalThis.fetch.
// Exercise its real HTTP transport against a loopback-only fake GitHub API.
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    const target = url.pathname;
    calls.push(req.method + ' ' + target);
    assert.equal(req.headers.authorization, 'token synthetic-github-token');
    let body;
    let status = 200;
    if (req.method === 'GET' && target === repoPath + '/pulls/42') {
      body = { number: 42, head: { sha: head }, base: { sha: previous }, changed_files: files.length };
    } else if (req.method === 'GET' && target === repoPath + '/pulls/42/files') {
      assert.equal(url.searchParams.get('per_page'), '100');
      assert.equal(url.searchParams.get('page'), '1');
      body = files;
    } else if (req.method === 'GET' && target === repoPath + '/contents/' + encodeURIComponent(filename)) {
      assert.equal(url.searchParams.get('ref'), head);
      body = { type: 'file', encoding: 'base64', size: Buffer.byteLength(code), content: Buffer.from(code).toString('base64') };
    } else if (req.method === 'POST' && target === repoPath + '/issues/42/comments') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const comment = JSON.parse(Buffer.concat(chunks).toString('utf8')).body;
      assert.ok(comment.includes(head) && comment.includes(previous) && comment.includes(report));
      assert.match(comment.slice(0, comment.indexOf(report)), /single-file review; cross-file behavior, deployed state and test outcomes are not verified/i);
      assert.ok(comment.includes('[View audited source at this commit](https://github.example.invalid/example/audit/blob/' + head + '/' + filename + ')'));
      body = { id: 123, issue_url: origin + repoPath + '/issues/42', url: origin + repoPath + '/issues/comments/123', body: comment };
      status = 201;
    }
    assert.notEqual(body, undefined, 'Unexpected API request: ' + req.method + ' ' + target);
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify(body));
  } catch (error) {
    calls.push('fixture assertion: ' + error.message);
    res.writeHead(500, { connection: 'close' });
    res.end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
const origin = 'http://127.0.0.1:' + port;
process.env.GITHUB_API_URL = origin + '/api/v3';
server.unref();

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (options?.host === '127.0.0.1' && Number(options.port) === port) {
    return connect.apply(this, args);
  }
  calls.push('unexpected socket');
  throw new Error('Only the fixture loopback endpoint may receive a socket connection');
};

globalThis.fetch = async (input, options) => {
  const target = String(input);
  calls.push(options.method + ' ' + target);
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  const provider = process.env['INPUT_API-PROVIDER'];
  const model = process.env['INPUT_MODEL'];
  const headers = new Headers(options.headers);
  assert.ok(!JSON.stringify([...headers]).includes('synthetic-github-token'));
  assert.doesNotMatch(options.body, /synthetic-(?:github-token|provider-key)/);
  const request = JSON.parse(options.body);
  let instructions, data, response;
  if (provider === 'gemini') {
    assert.equal(target, 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent');
    assert.equal(headers.get('x-goog-api-key'), 'synthetic-provider-key');
    assert.equal(headers.get('authorization'), null);
    assert.equal(request.contents[0].role, 'user');
    instructions = request.systemInstruction.parts[0].text;
    data = request.contents[0].parts[0].text;
    response = { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: report }] } }] };
  } else if (provider === 'anthropic') {
    assert.equal(target, 'https://api.anthropic.com/v1/messages');
    assert.equal(headers.get('x-api-key'), 'synthetic-provider-key');
    assert.equal(headers.get('anthropic-version'), '2023-06-01');
    assert.equal(headers.get('authorization'), null);
    assert.equal(request.model, model);
    assert.equal(request.messages[0].role, 'user');
    instructions = request.system;
    data = request.messages[0].content;
    response = { stop_reason: 'end_turn', role: 'assistant', type: 'message', content: [{ type: 'text', text: report }] };
  } else {
    const endpoints = {
      openai: 'https://api.openai.com/v1/chat/completions',
      deepseek: 'https://api.deepseek.com/v1/chat/completions',
      groq: 'https://api.groq.com/openai/v1/chat/completions',
      openrouter: 'https://openrouter.ai/api/v1/chat/completions',
    };
    assert.ok(Object.hasOwn(endpoints, provider));
    assert.equal(target, endpoints[provider]);
    assert.equal(headers.get('authorization'), 'Bearer synthetic-provider-key');
    if (model) assert.equal(request.model, model);
    assert.equal(request.messages[0].role, 'system');
    assert.equal(request.messages[1].role, 'user');
    instructions = request.messages[0].content;
    data = request.messages[1].content;
    response = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: report } }] };
  }
  assert.match(instructions, /Impact and preconditions/);
  assert.match(instructions, /Verification/);
  assert.match(instructions, /No findings identified in the supplied file/);
  assert.deepEqual(JSON.parse(data), { filename, source: code });
  return new Response(JSON.stringify(response), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
};
