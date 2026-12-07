import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { holdClientReadback, recoverByGet, deploymentsPath, branch, marker } from './hold-cloud.mjs';
import { chain, ledger, sha256 } from './record.mjs';
import { checkWriteSlot, confirmBlockedAlternative, settings } from './hold-ledger.mjs';
import { project, projectPath, previousIntent } from './cloud-evidence.mjs';

const now = Date.parse('2026-12-07T23:00:00Z');
const projectId = 'sample-isolated-project';
const config = { name: project, id: projectId, production_branch: 'reserved-no-production-upload',
  subdomain: project + '.pages.dev' };
const firstUuid = '11111111-aaaa-4444-8888-222222222222';
const secondUuid = '33333333-bbbb-4444-8888-444444444444';
const currentUuid = '55555555-cccc-4444-8888-666666666666';
const archive = fileURLToPath(new URL('../preview-fixture/site.tar', import.meta.url));
const html = execFileSync('tar', ['-xOf', archive, 'index.html']);

function deployment(uuid, intent, stage = 'success') {
  return {
    id: uuid.toUpperCase(),
    project_id: projectId,
    project_name: project,
    environment: 'preview',
    deployment_trigger: { type: 'ad_hoc', metadata: { branch: 'check-' + intent,
      commit_message: 'pages-intent:' + intent, commit_hash: settings.record.sha } },
    latest_stage: { name: 'deploy', status: stage, ended_on: '2026-12-07T22:59:00Z' },
    aliases: ['https://check-' + intent + '.' + project + '.pages.dev'],
    url: 'https://abc12345.' + project + '.pages.dev',
  };
}

const old = [
  deployment(firstUuid, previousIntent),
  deployment(secondUuid, chain.prep.record.intentId),
];
const fixtureBaseline = [
  { intent: previousIntent, fingerprint: sha256(firstUuid) },
  { intent: chain.prep.record.intentId, fingerprint: sha256(secondUuid) },
];

function transport(options = {}) {
  const calls = { sent: 0, ledger: 0, html: 0, listing: 0 };
  const io = {
    now: () => now,
    sleep() {},
    requirePrepared() {
      calls.ledger += 1;
      assert.notEqual(calls.ledger, options.takeSlotAt);
    },
    deploy(actual) {
      assert.deepEqual(actual, { project, branch, marker, sha: settings.record.sha });
      calls.sent += 1;
      if (options.uploadUnknown) throw new Error('fixture unavailable');
    },
    read(path) {
      if (path === '/pages/projects?page=1&per_page=3') return { result: [config], result_info: { total_count: 1 } };
      if (path === projectPath) return { result: config };
      const subject = deployment(currentUuid, settings.record.intentId, options.providerStage);
      const matches = [...old, subject];
      if (path === deploymentsPath + '?page=1&per_page=3') {
        calls.listing += 1;
        if (options.holdGetUnavailable && calls.sent) throw new Error('fixture unavailable');
        const result = calls.sent || options.recovery ? matches : old;
        return { result, result_info: { total_count: result.length } };
      }
      const item = matches.find((entry) => path === deploymentsPath + '/' + entry.id.toLowerCase());
      assert.ok(item);
      return { result: item };
    },
    html: () => {
      calls.html += 1;
      return options.wrongBytes ? Buffer.from('different') : html;
    },
  };
  return { io, calls };
}

test('holds the client read response after exactly one deployment invocation', async () => {
  const { io, calls } = transport();
  const result = await holdClientReadback(io, fixtureBaseline);
  assert.deepEqual(result, { terminalState: 'unconfirmed', clientReadbackHeld: true, observedAt: new Date(now).toISOString() });
  assert.deepEqual(calls, { sent: 1, ledger: 2, html: 0, listing: 2 });
});

test('if PREP is lost before send, neither submission nor the injected response hold occurs', async () => {
  const { io, calls } = transport({ takeSlotAt: 2 });
  assert.deepEqual(await holdClientReadback(io, fixtureBaseline), {
    terminalState: 'blocked', clientReadbackHeld: false, observedAt: new Date(now).toISOString(),
  });
  assert.equal(calls.sent, 0);
});

for (const options of [{ uploadUnknown: true }, { holdGetUnavailable: true }]) {
  test('transport uncertainty is pending without falsely recording a simulated hold', async () => {
    const { io, calls } = transport(options);
    assert.deepEqual(await holdClientReadback(io, fixtureBaseline), {
      terminalState: 'unconfirmed', clientReadbackHeld: false, observedAt: new Date(now).toISOString(),
    });
    assert.equal(calls.sent, 1);
  });
}

test('recovery uses GET only and identifies the original deployment, never the intent UUID', async () => {
  const { io, calls } = transport({ recovery: true });
  const recovered = await recoverByGet(io, 2, fixtureBaseline);
  assert.equal(recovered.terminalState, 'success');
  assert.equal(recovered.deploymentFingerprint, sha256(currentUuid));
  assert.notEqual(recovered.deploymentFingerprint, sha256(settings.record.intentId));
  assert.equal(calls.sent, 0);
  assert.equal(calls.html, 2);
});

for (const options of [{ providerStage: 'canceled' }, { providerStage: 'active' }, { wrongBytes: true }]) {
  test('simulated provider cancellation, delay or wrong bytes do not close or resend', async () => {
    const { io, calls } = transport({ ...options, recovery: true });
    assert.equal((await recoverByGet(io, 2, fixtureBaseline)).terminalState, 'unconfirmed');
    assert.equal(calls.sent, 0);
  });
}

function github(entry) {
  return async (path) => path.includes('/git/ref/') ?
    { ref: ledger, object: { type: 'commit', sha: entry.sha } } :
    { sha: entry.sha, message: JSON.stringify(entry.record), tree: { sha: chain.tree },
      parents: [{ sha: settings.record.afterOutcome }] };
}

test('a different fixed PREP is rejected while the original slot is open', async () => {
  assert.equal(await confirmBlockedAlternative(github(settings)), true);
  assert.deepEqual(await checkWriteSlot(settings.nextProbe, github(settings)), {
    candidateOwnsSlot: false, unresolved: true,
  });
  assert.deepEqual(await checkWriteSlot(settings.nextProbe, github(settings.nextProbe)), {
    candidateOwnsSlot: true, unresolved: true,
  });
});
