import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chain } from '../trial/record.mjs';
import { FIXTURE, isolatedPush, observe } from './preview.mjs';
import { singlePost } from './pin-wrangler.mjs';

const TIME = Date.parse('2026-12-08T00:00:00Z');
const ID = 'ffffffff-eeee-4ddd-8ccc-bbbbbbbbbbbb';
const priorId = '37a9c27b-c39d-4908-8516-ae7aae44f9d9';
const suffix = priorId.replaceAll('-', '');
const project = 'record-preview-' + suffix;
const branch = 'check-' + FIXTURE.intentId;
const domain = project + '.pages.dev';
const alias = 'https://' + branch + '.' + domain;
const shortAlias = 'https://' + branch.slice(0, -14).replace(/-$/u, '') + '.' + domain;
const projectId = 'synthetic-project';
const URL_FIXTURE = 'https://abcd1234.' + domain;
const projectPath = '/pages/projects/' + project;
const priorMarker = chain.correction.record.correctedDigest;
const priorUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const priorFingerprint = createHash('sha256').update(priorUuid).digest('hex');
const prep = chain.prep.sha;
const record = {
  ref: { ref: 'refs/heads/pages-ledger-connection', object: { sha: prep, type: 'commit' } },
  commit: { sha: prep, parents: [{ sha: chain.abort.sha }],
    message: JSON.stringify({ v: 1, sandboxOnly: true, kind: 'intent', ...FIXTURE, source: 'push',
      after: FIXTURE.sha, afterCfDigest: priorMarker, basis: chain.prep.record.basis }) },
};
const archivePath = fileURLToPath(new URL('./site.tar', import.meta.url));
const archive = readFileSync(archivePath);
const index = execFileSync('tar', ['-xOf', archivePath, 'index.html']);
const indexDigest = createHash('sha256').update(index).digest('hex');

function makeFixture(options = {}) {
  const calls = { deploy: 0, polls: 0, html: 0 };
  let intentReads = 0;
  const config = { id: projectId, name: project, production_branch: 'reserved-no-production-upload', subdomain: domain };
  const priorDeployment = { id: priorUuid, project_id: config.id, project_name: project,
    environment: 'preview', deployment_trigger: { type: 'ad_hoc', metadata: { branch: 'check-' + priorId,
      commit_message: 'pages-intent:' + priorId, commit_hash: FIXTURE.sha } },
    latest_stage: { name: 'deploy', status: options.priorStatus ?? 'success' } };
  const deployed = () => ({
    id: ID.toUpperCase(),
    environment: 'preview',
    project_id: projectId,
    project_name: project,
    deployment_trigger: { type: 'ad_hoc', metadata: {
      branch, commit_message: 'pages-intent:' + FIXTURE.intentId, commit_hash: FIXTURE.sha,
    } },
    latest_stage: { name: 'deploy', status: 'success', ended_on: '2026-12-08T00:00:12Z' },
    aliases: [options.shortAlias ? shortAlias : alias],
    url: URL_FIXTURE,
  });
  const listed = (result) => ({ result, result_info: { page: 1, total_pages: 1, total_count: result.length } });
  const internal = new Error('simulated exception with private provider details ' + URL_FIXTURE);
  return {
    calls,
    io: {
      intent: () => {
        intentReads += 1;
        return options.losePrepAt === intentReads ? null : (options.intent ?? record);
      },
      artifact: () => options.artifact ?? archive,
      prepare: () => indexDigest,
      verify: () => ({ result: options.verified ?? { status: 'active', expires_on: '2026-12-08T01:00:00Z' } }),
      read(path) {
        if (path === projectPath) return { result: config };
        if (path === projectPath + '/deployments/' + priorUuid) {
          return { result: { ...priorDeployment, id: options.detailId ?? priorUuid.toUpperCase() } };
        }
        if (path === '/pages/projects?page=1&per_page=3') return listed(options.projects ?? [config]);
        assert.equal(path, projectPath + '/deployments?page=1&per_page=3');
        if (calls.deploy === 0) return listed(options.existingDeployment ? [priorDeployment, deployed()] : [priorDeployment]);
        calls.polls += 1;
        if (options.hiddenSecond) return { result: [priorDeployment, deployed()], result_info: { total_count: 3 } };
        if (options.delayed && calls.polls === 1) return listed([priorDeployment]);
        const item = deployed();
        options.edit?.(item, calls);
        if (options.noPrior) return listed([item]);
        return listed(options.duplicate ? [priorDeployment, item, item] : [priorDeployment, item]);
      },
      deploy(args) {
        calls.deploy += 1;
        assert.deepEqual(args, { project, preview: branch, sha: FIXTURE.sha, marker: 'pages-intent:' + FIXTURE.intentId });
        if (options.uploadUnknown) throw internal;
      },
      html(url) {
        calls.html += 1;
        assert.ok([URL_FIXTURE + '/', (options.shortAlias ? shortAlias : alias) + '/'].includes(url.href));
        if (options.htmlMismatch) return Buffer.from('Build 000000000000 · main');
        return options.htmlSameBuildDifferentBytes ? Buffer.concat([index, Buffer.from(' ')]) : index;
      },
      now: () => TIME,
      sleep() {},
    },
  };
}

test('simulated successful preview outputs only terminal state, observed time and normalized UUID fingerprint', async () => {
  const { io, calls } = makeFixture({ delayed: true });
  assert.deepEqual(await observe(io, 18, priorFingerprint), {
    terminalState: 'success',
    observedAt: new Date(TIME).toISOString(),
    deploymentFingerprint: createHash('sha256').update(ID).digest('hex'),
  });
  assert.deepEqual(calls, { deploy: 1, polls: 3, html: 2 });
});

test('a long branch uses only the bound shortened alias returned by the API', async () => {
  assert.equal(branch.length, 42);
  const { io, calls } = makeFixture({ shortAlias: true });
  assert.equal((await observe(io, 18, priorFingerprint)).terminalState, 'success');
  assert.deepEqual(calls, { deploy: 1, polls: 2, html: 2 });
});

for (const [description, edit] of [
  ['other project ID', (d) => { d.project_id = 'different'; }],
  ['other project name', (d) => { d.project_name = 'different'; }],
  ['other source branch', (d) => { d.deployment_trigger.metadata.branch = 'different'; }],
  ['other intent', (d) => { d.deployment_trigger.metadata.commit_message = 'pages-intent:different'; }],
  ['unrelated alias', (d) => { d.aliases = ['https://unexpected.' + domain]; }],
  ['low-entropy alias', (d) => { d.aliases = ['https://check-37a9c27b.' + domain]; }],
  ['project root alias', (d) => { d.aliases = ['https://' + domain]; }],
  ['other project alias', (d) => { d.aliases = ['https://' + branch + '.other.pages.dev']; }],
  ['alias credentials', (d) => { d.aliases = [alias.replace('https://', 'https://user@')]; }],
  ['alias with trailing whitespace', (d) => { d.aliases = [alias + '\n']; }],
  ['non-root alias path', (d) => { d.aliases = [alias + '/unexpected']; }],
  ['multiple aliases', (d) => { d.aliases = [alias, shortAlias]; }],
  ['missing alias', (d) => { d.aliases = []; }],
]) {
  test('rejects ' + description + ' before HTML lookup', async () => {
    const { io, calls } = makeFixture({ edit });
    assert.equal((await observe(io, 2, priorFingerprint)).terminalState, 'unconfirmed');
    assert.equal(calls.html, 0);
    assert.equal(calls.deploy, 1);
  });
}

for (const [description, options] of [
  ['tampered artifact', { artifact: Buffer.from('invalid fixture') }],
  ['different fixed receipt', { intent: { ...record, ref: { ...record.ref, object: { ...record.ref.object, sha: 'a'.repeat(40) } } } }],
  ['another project', { projects: [{ name: 'unknown' }] }],
  ['an extra project alongside the approved existing one', { projects: [{ name: project }, { name: 'unknown' }] }],
  ['an existing deployment on the candidate branch', { existingDeployment: true }],
  ['no existing project', { projects: [] }],
  ['previous preview still active', { priorStatus: 'active' }],
  ['same list entry with different detail ID', { detailId: ID }],
  ['PREP no longer current before uploading', { losePrepAt: 2 }],
  ['unverified expiry', { verified: { status: 'active' } }],
  ['insufficient remaining token validity', { verified: { status: 'active', expires_on: '2026-12-08T00:04:59Z' } }],
]) {
  test('simulated preflight stops on ' + description, async () => {
    const { io, calls } = makeFixture(options);
    assert.equal((await observe(io, 18, priorFingerprint)).terminalState, 'blocked');
    assert.equal(calls.deploy, 0);
  });
}

for (const [description, options] of [
  ['unknown upload', { uploadUnknown: true }],
  ['cancellation', { edit: (d) => { d.latest_stage.status = 'canceled'; } }],
  ['delayed terminal observation', { edit: (d) => { d.latest_stage.status = 'active'; } }],
  ['duplicate deployments', { duplicate: true }],
  ['the previous deployment disappeared', { noPrior: true }],
  ['more deployments behind pagination', { hiddenSecond: true }],
  ['wrong build SHA', { edit: (d) => { d.deployment_trigger.metadata.commit_hash = 'a'.repeat(40); } }],
  ['non-preview environment', { edit: (d) => { d.environment = 'production'; } }],
  ['foreign URL', { edit: (d) => { d.url = 'https://foreign.invalid'; } }],
  ['stale public Build', { htmlMismatch: true }],
  ['matching Build but different HTML bytes', { htmlSameBuildDifferentBytes: true }],
  ['different alias after HTML readback', { edit: (d, calls) => { if (calls.polls > 1) d.aliases = [shortAlias]; } }],
  ['second deployment after HTML readback', { edit: (d, calls) => { if (calls.polls > 1) d.id = '11111111-2222-4333-8444-555555555555'; } }],
]) {
  test('simulated ' + description + ' stays unconfirmed and never retries the write', async () => {
    const { io, calls } = makeFixture(options);
    assert.deepEqual(await observe(io, 3, priorFingerprint), { terminalState: 'unconfirmed', observedAt: new Date(TIME).toISOString() });
    assert.equal(calls.deploy, 1);
    if (description === 'foreign URL') assert.equal(calls.html, 0);
  });
}

test('the prior intent hash rejects the same deployment before upload', async () => {
  const { io, calls } = makeFixture();
  assert.equal((await observe(io, 2, chain.correction.record.oldDigest)).terminalState, 'blocked');
  assert.deepEqual(calls, { deploy: 0, polls: 0, html: 0 });
});

test('only the initial push of the exact isolated branch may run', () => {
  const sha = 'a'.repeat(40);
  const ref = 'refs/heads/pages-preview-corrected-08fe589d';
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
