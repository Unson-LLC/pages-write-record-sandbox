import { strict as assert } from 'node:assert';
import { chain, sha256 } from './record.mjs';
import { settings, requirePrepared } from './hold-ledger.mjs';
import { completeList, deploymentId, matchesFingerprint, project, projectId, projectPath } from './cloud-evidence.mjs';

export const branch = 'check-' + settings.record.intentId;
export const marker = 'pages-intent:' + settings.record.intentId;
export const deploymentsPath = projectPath + '/deployments';
const baseline = [
  { intent: chain.correction.record.intentId, fingerprint: chain.correction.record.correctedDigest },
  { intent: chain.prep.record.intentId, fingerprint: settings.record.afterCfDigest },
];
const current = { intent: settings.record.intentId };

function identity(deployment, expected, id) {
  assert.equal(deployment?.project_id, id);
  assert.equal(deployment.project_name, project);
  assert.equal(deployment.environment, 'preview');
  const trigger = deployment.deployment_trigger;
  assert.equal(trigger?.type, 'ad_hoc');
  assert.equal(trigger.metadata?.branch, 'check-' + expected.intent);
  assert.equal(trigger.metadata.commit_message, 'pages-intent:' + expected.intent);
  assert.equal(trigger.metadata.commit_hash, settings.record.sha);
  if (expected.fingerprint) assert.equal(matchesFingerprint(deployment, expected.fingerprint), true);
  return deploymentId(deployment.id);
}

function terminal(deployment) {
  return deployment.latest_stage?.name === 'deploy' && deployment.latest_stage.status === 'success' &&
    Number.isFinite(Date.parse(deployment.latest_stage.ended_on));
}

function sameUrls(left, right) {
  return left.every((url, index) => url.href === right[index].href);
}

function exactUrls(deployment) {
  assert.ok(Array.isArray(deployment.aliases) && deployment.aliases.length === 1);
  function parse(value) {
    assert.equal(typeof value, 'string');
    const match = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)([.][a-z0-9.-]+)\/?$/u.exec(value);
    assert.equal(match?.[0], value);
    assert.equal(match[2], '.' + project + '.pages.dev');
    return [new URL(value), match[1]];
  }
  const [direct, directLabel] = parse(deployment.url);
  const [alias, aliasLabel] = parse(deployment.aliases[0]);
  assert.match(directLabel, /^[0-9a-f]{8,40}$/u);
  assert.ok(branch.startsWith(aliasLabel) && aliasLabel.slice(6).replaceAll('-', '').length >= 12);
  assert.notEqual(direct.hostname, alias.hostname);
  return [direct, alias];
}

export async function responseSnapshot(read, maximum, trustedBaseline = baseline) {
  const [listed] = await completeList(read, '/pages/projects', 1);
  const id = projectId(listed);
  assert.equal(projectId((await read(projectPath)).result), id);
  const records = await completeList(read, deploymentsPath, maximum);
  const consumed = new Set();
  for (const expected of trustedBaseline) {
    const matches = records.filter((record) => matchesFingerprint(record, expected.fingerprint));
    assert.equal(matches.length, 1);
    const previous = matches[0];
    const uuid = identity(previous, expected, id);
    assert.equal(terminal(previous), true);
    const { result: detail } = await read(deploymentsPath + '/' + uuid);
    assert.equal(identity(detail, expected, id), uuid);
    assert.equal(terminal(detail), true);
    assert.equal(detail.latest_stage.ended_on, previous.latest_stage.ended_on);
    consumed.add(previous);
  }
  const extra = records.filter((record) => !consumed.has(record));
  assert.ok(extra.length <= 1);
  return { id, candidate: extra[0] };
}

export async function holdClientReadback(io, trustedBaseline = baseline) {
  let attempted = false;
  const finish = (terminalState, clientReadbackHeld) =>
    ({ terminalState, clientReadbackHeld, observedAt: new Date(io.now()).toISOString() });
  try {
    await io.requirePrepared();
    const { candidate } = await responseSnapshot(io.read, 2, trustedBaseline);
    assert.equal(candidate, undefined);
    await io.requirePrepared();
    attempted = true;
    await io.deploy({ project, branch, marker, sha: settings.record.sha });
    // This one GET is real. Its returned verification payload is discarded by
    // the client before reconciliation, after the single upload invocation.
    await io.read(deploymentsPath + '?page=1&per_page=3');
    return finish('unconfirmed', true);
  } catch {
    return finish(attempted ? 'unconfirmed' : 'blocked', false);
  }
}

export async function recoverByGet(io, tries = 18, trustedBaseline = baseline) {
  const finish = (terminalState) => ({ terminalState, observedAt: new Date(io.now()).toISOString() });
  try {
    for (let index = 0; index < tries; index += 1) {
      await io.requirePrepared();
      const { candidate, id } = await responseSnapshot(io.read, 3, trustedBaseline);
      if (candidate && terminal(candidate)) {
        const uuid = identity(candidate, current, id);
        const { result: detail } = await io.read(deploymentsPath + '/' + uuid);
        assert.equal(identity(detail, current, id), uuid);
        assert.equal(terminal(detail), true);
        assert.equal(detail.latest_stage.ended_on, candidate.latest_stage.ended_on);
        const urls = exactUrls(detail);
        assert.ok(sameUrls(urls, exactUrls(candidate)));
        const pages = await Promise.all(urls.map(io.html));
        const build = 'Build ' + settings.record.sha.slice(0, 12) + ' · main';
        assert.ok(pages.every((page) => Buffer.isBuffer(page) && sha256(page) === settings.indexDigest &&
          page.toString('utf8').includes(build)));
        const { result: repeated } = await io.read(deploymentsPath + '/' + uuid);
        assert.equal(identity(repeated, current, id), uuid);
        assert.equal(terminal(repeated), true);
        assert.equal(repeated.latest_stage.ended_on, detail.latest_stage.ended_on);
        assert.ok(sameUrls(urls, exactUrls(repeated)));
        const latest = await responseSnapshot(io.read, 3, trustedBaseline);
        assert.equal(identity(latest.candidate, current, latest.id), uuid);
        assert.ok(sameUrls(urls, exactUrls(latest.candidate)));
        await io.requirePrepared();
        return { ...finish('success'), deploymentFingerprint: sha256(uuid) };
      }
      if (index < tries - 1) await io.sleep();
    }
  } catch { /* Only state and fingerprint cross the output boundary. */ }
  return finish('unconfirmed');
}

export function cloudTransport(env) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
  assert.match(account ?? '', /^[0-9a-f]{32}$/u);
  assert.match(token ?? '', /^[A-Za-z0-9_-]{20,256}$/u);
  async function api(path, accountScoped = true) {
    const scope = accountScoped ? '/accounts/' + account : '';
    const response = await fetch('https://api.cloudflare.com/client/v4' + scope + path, {
      method: 'GET', headers: { Authorization: 'Bearer ' + token },
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.success, true);
    return payload;
  }
  return {
    read: api,
    verify: () => api('/user/tokens/verify', false),
    requirePrepared,
    now: Date.now,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 3000)),
    html: async (url) => {
      const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(8000) });
      assert.equal(response.status, 200);
      return Buffer.from(await response.arrayBuffer());
    },
  };
}
