import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { FIXTURE, isolatedPush, observe } from './preview.mjs';
import { singlePost } from './pin-wrangler.mjs';

const TIME = Date.parse('2026-12-08T00:00:00Z');
const ID = 'ffffffff-eeee-4ddd-8ccc-bbbbbbbbbbbb';
const suffix = FIXTURE.intentId.replaceAll('-', '');
const project = 'record-preview-' + suffix;
const branch = 'check-' + FIXTURE.intentId;
const domain = project + '.pages.dev';
const alias = 'https://' + branch + '.' + domain;
const URL_FIXTURE = 'https://abcd1234.' + domain;
const projectPath = '/pages/projects/' + project;
const record = {
  sha: 'f36f11daeca35c7a4887512f9e7c23695088391f',
  message: JSON.stringify({ v: 1, kind: 'intent', ...FIXTURE }),
};
const archive = readFileSync(new URL('./site.tar', import.meta.url));

function makeFixture(options = {}) {
  const calls = { create: 0, deploy: 0, polls: 0, html: 0 };
  const config = { name: project, production_branch: 'reserved-no-production-upload', subdomain: domain };
  const deployed = () => ({
    id: ID.toUpperCase(),
    environment: 'preview',
    deployment_trigger: { type: 'ad_hoc', metadata: {
      branch, commit_message: 'pages-intent:' + FIXTURE.intentId, commit_hash: FIXTURE.sha,
    } },
    latest_stage: { name: 'deploy', status: 'success', ended_on: '2026-12-08T00:00:12Z' },
    aliases: [alias],
    url: URL_FIXTURE,
  });
  const listed = (result) => ({ result, result_info: { page: 1, total_pages: 1, total_count: result.length } });
  const internal = new Error('simulated exception with private provider details ' + URL_FIXTURE);
  return {
    calls,
    io: {
      intent: () => options.intent ?? record,
      artifact: () => options.artifact ?? archive,
      prepare() {},
      verify: () => ({ result: options.verified ?? { status: 'active', expires_on: '2026-12-08T01:00:00Z' } }),
      create(name, production) {
        calls.create += 1;
        assert.equal(name, project);
        assert.equal(production, config.production_branch);
        if (options.createUnknown) throw internal;
        return { result: config };
      },
      read(path) {
        if (path === projectPath) return { result: config };
        if (path === '/pages/projects?page=1&per_page=2') return listed(options.projects ?? []);
        assert.equal(path, projectPath + '/deployments?page=1&per_page=2');
        if (calls.deploy === 0) return listed([]);
        calls.polls += 1;
        if (options.hiddenSecond) return { result: [deployed()], result_info: { total_count: 2 } };
        if (options.delayed && calls.polls === 1) return listed([]);
        const item = deployed();
        options.edit?.(item, calls);
        return listed(options.duplicate ? [item, item] : [item]);
      },
      deploy(args) {
        calls.deploy += 1;
        assert.deepEqual(args, { project, preview: branch, sha: FIXTURE.sha, marker: 'pages-intent:' + FIXTURE.intentId });
        if (options.uploadUnknown) throw internal;
      },
      html(url) {
        calls.html += 1;
        assert.ok([URL_FIXTURE + '/', alias + '/'].includes(url.href));
        return options.htmlMismatch ? 'Build 000000000000 · main' : 'Build ' + FIXTURE.sha.slice(0, 12) + ' · main';
      },
      now: () => TIME,
      sleep() {},
    },
  };
}

test('simulated successful preview outputs only terminal state, observed time and normalized UUID fingerprint', async () => {
  const { io, calls } = makeFixture({ delayed: true });
  assert.deepEqual(await observe(io), {
    terminalState: 'success',
    observedAt: new Date(TIME).toISOString(),
    deploymentFingerprint: createHash('sha256').update(ID).digest('hex'),
  });
  assert.deepEqual(calls, { create: 1, deploy: 1, polls: 3, html: 2 });
});

for (const [description, options] of [
  ['tampered artifact', { artifact: Buffer.from('invalid fixture') }],
  ['different fixed receipt', { intent: { ...record, sha: 'a'.repeat(40) } }],
  ['nonempty account', { projects: [{ name: 'already-exists' }] }],
  ['unverified expiry', { verified: { status: 'active' } }],
  ['insufficient remaining token validity', { verified: { status: 'active', expires_on: '2026-12-08T00:04:59Z' } }],
]) {
  test('simulated preflight stops on ' + description, async () => {
    const { io, calls } = makeFixture(options);
    assert.equal((await observe(io)).terminalState, 'blocked');
    assert.equal(calls.create, 0);
    assert.equal(calls.deploy, 0);
  });
}

for (const [description, options] of [
  ['unknown project creation', { createUnknown: true }],
  ['unknown upload', { uploadUnknown: true }],
  ['cancellation', { edit: (d) => { d.latest_stage.status = 'canceled'; } }],
  ['delayed terminal observation', { edit: (d) => { d.latest_stage.status = 'active'; } }],
  ['duplicate deployments', { duplicate: true }],
  ['more deployments behind pagination', { hiddenSecond: true }],
  ['wrong build SHA', { edit: (d) => { d.deployment_trigger.metadata.commit_hash = 'a'.repeat(40); } }],
  ['non-preview environment', { edit: (d) => { d.environment = 'production'; } }],
  ['foreign URL', { edit: (d) => { d.url = 'https://foreign.invalid'; } }],
  ['stale public Build', { htmlMismatch: true }],
  ['second deployment after HTML readback', { edit: (d, calls) => { if (calls.polls > 1) d.id = '11111111-2222-4333-8444-555555555555'; } }],
]) {
  test('simulated ' + description + ' stays unconfirmed and never retries the write', async () => {
    const { io, calls } = makeFixture(options);
    assert.deepEqual(await observe(io, 3), { terminalState: 'unconfirmed', observedAt: new Date(TIME).toISOString() });
    assert.equal(calls.create, 1);
    assert.equal(calls.deploy, options.createUnknown ? 0 : 1);
    if (description === 'foreign URL') assert.equal(calls.html, 0);
  });
}

test('only the initial push of the exact isolated branch may run', () => {
  const sha = 'a'.repeat(40);
  const ref = 'refs/heads/pages-preview-check-37a9c27b';
  const env = {
    GITHUB_REPOSITORY: 'Unson-LLC/pages-write-record-sandbox', GITHUB_REPOSITORY_ID: '1487631203',
    GITHUB_REF: ref, GITHUB_EVENT_NAME: 'push', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha,
  };
  const event = { repository: { id: 1487631203 }, ref, created: true, deleted: false, forced: false,
    before: '0'.repeat(40), after: sha };
  assert.equal(isolatedPush(env, event, sha), true);
  assert.equal(isolatedPush({ ...env, GITHUB_EVENT_NAME: 'pull_request' }, event, sha), false);
  assert.equal(isolatedPush({ ...env, GITHUB_RUN_ATTEMPT: '2' }, event, sha), false);
  assert.equal(isolatedPush(env, { ...event, created: false }, sha), false);
  assert.equal(isolatedPush(env, { ...event, forced: true }, sha), false);
  assert.equal(isolatedPush(env, { ...event, repository: { id: 1 } }, sha), false);
  assert.equal(isolatedPush(env, event, 'b'.repeat(40)), false);
});

test('simulated Wrangler unknown error does not retry the deployment POST or follow redirects', async () => {
  let requests = 0;
  const submit = runInNewContext('(async () => {\n' + singlePost + '})', {
    COMPLIANCE_REGION_CONFIG_PUBLIC: {},
    accountId: 'fixture',
    projectName: project,
    formData: {},
    fetchResult(_region, _path, options) {
      requests += 1;
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      throw Object.assign(new Error('simulated provider uncertainty'), { code: 8000000 });
    },
  });
  await assert.rejects(submit, /simulated provider uncertainty/);
  assert.equal(requests, 1);
});
