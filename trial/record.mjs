import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const chain = JSON.parse(readFileSync(new URL('./chain.json', import.meta.url)));
const { correction, abort, prep, oldOutcome, blockedPrep } = chain;
export const repository = 'Unson-LLC/pages-write-record-sandbox';
export const repositoryId = 1487631203;
export const ledger = 'refs/heads/pages-ledger-connection';
export const sha256 = (string) => createHash('sha256').update(string).digest('hex');

export async function get(path, token) {
  const headers = { 'x-github-api-version': '2022-11-28', accept: 'application/vnd.github+json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch('https://api.github.com' + path, {
    method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(8_000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

export async function readTip(read = get) {
  const ref = await read(`/repos/${repository}/git/ref/heads/pages-ledger-connection`);
  assert.equal(ref.ref, ledger);
  assert.equal(ref.object.type, 'commit');
  assert.match(ref.object.sha, /^[0-9a-f]{40}$/u);
  return ref.object.sha;
}

const readCommit = (read, sha) => read(`/repos/${repository}/git/commits/${sha}`);

export function exactRecord(commit, entry) {
  assert.equal(commit.sha, entry.sha);
  assert.equal(commit.tree.sha, chain.tree);
  assert.deepEqual(commit.parents.map(({ sha }) => sha), [entry.parent]);
  assert.deepEqual(JSON.parse(commit.message), entry.record);
}

export async function verifyBase(read = get) {
  const [historical, pending] = await Promise.all([readCommit(read, oldOutcome), readCommit(read, blockedPrep)]);
  assert.equal(historical.sha, oldOutcome);
  assert.equal(historical.tree.sha, chain.tree);
  const failed = correction.record;
  const success = JSON.parse(historical.message);
  assert.equal(success.kind, 'outcome');
  assert.equal(success.result, 'success');
  assert.equal(success.cfStage, 'deploy/success');
  assert.equal(success.intentId, failed.intentId);
  assert.equal(success.cfDigest, failed.oldDigest);
  assert.equal(sha256(success.intentId), failed.oldDigest);
  assert.match(failed.correctedDigest, /^[0-9a-f]{64}$/u);
  assert.notEqual(failed.correctedDigest, failed.oldDigest);
  const open = JSON.parse(pending.message);
  assert.equal(pending.sha, blockedPrep);
  assert.equal(pending.tree.sha, chain.tree);
  assert.deepEqual(pending.parents.map(({ sha }) => sha), [oldOutcome]);
  assert.equal(open.kind, 'intent');
  assert.equal(open.afterCfDigest, failed.oldDigest);
  for (const key of ['intentId', 'runId', 'attempt', 'sha', 'artifactDigest']) {
    assert.equal(open[key], abort.record[key]);
  }
}

export async function verifySourceRuns(read = get) {
  const evidence = correction.record.evidence;
  for (const [key, expectedConclusion] of [['blocked', 'failure'], ['diagnostic', 'success']]) {
    const fixed = evidence[key];
    const run = await read(`/repos/${repository}/actions/runs/${fixed.runId}`);
    assert.equal(run.id, fixed.runId);
    assert.equal(run.head_sha, fixed.head);
    assert.equal(run.run_attempt, fixed.attempt);
    assert.equal(run.status, 'completed');
    assert.equal(run.conclusion, expectedConclusion);
    assert.equal(run.event, 'push');
  }
}

export async function verifyLedger(includePrep, read = get) {
  await Promise.all([verifyBase(read), verifySourceRuns(read)]);
  const entries = includePrep ? [correction, abort, prep] : [correction, abort];
  await Promise.all(entries.map(async (entry) => exactRecord(await readCommit(read, entry.sha), entry)));
  assert.equal(await readTip(read), entries.at(-1).sha);
}
