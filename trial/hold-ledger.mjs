import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { chain, exactRecord, get, readTip, repository } from './record.mjs';

export const settings = JSON.parse(readFileSync(new URL('./hold-settings.json', import.meta.url)));
const getCommit = (read, sha) => read(`/repos/${repository}/git/commits/${sha}`);

export async function verifyBaseOutcome(read = get) {
  const last = settings.record.afterOutcome;
  const [previous, priorPrep, run] = await Promise.all([
    getCommit(read, last),
    getCommit(read, chain.prep.sha),
    read(`/repos/${repository}/actions/runs/${settings.priorTrialRun.id}`),
  ]);
  exactRecord(priorPrep, chain.prep);
  assert.equal(previous.sha, last);
  assert.equal(previous.tree.sha, chain.tree);
  assert.deepEqual(previous.parents.map(({ sha }) => sha), [chain.prep.sha]);
  const record = JSON.parse(previous.message);
  assert.equal(record.kind, 'outcome');
  assert.equal(record.result, 'success');
  assert.equal(record.intentId, chain.prep.record.intentId);
  assert.equal(record.sha, settings.record.sha);
  assert.equal(record.cfDigest, settings.record.afterCfDigest);
  assert.equal(record.cfStage, 'deploy/success');
  assert.equal(run.id, settings.priorTrialRun.id);
  assert.equal(run.head_sha, settings.priorTrialRun.head);
  assert.equal(run.run_attempt, settings.priorTrialRun.attempt);
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'success');
}

export async function checkWriteSlot(expected, read = get) {
  const head = await readTip(read);
  const commit = await getCommit(read, head);
  assert.equal(commit.sha, head);
  const entry = JSON.parse(commit.message);
  const candidateOwnsSlot = head === expected.sha && entry.kind === 'intent' &&
    entry.intentId === expected.record.intentId && entry.sandboxOnly === true;
  return { candidateOwnsSlot, unresolved: entry.kind === 'intent' };
}

export async function requirePrepared(read = get) {
  const slot = await checkWriteSlot(settings, read);
  assert.equal(slot.candidateOwnsSlot, true);
  exactRecord(await getCommit(read, settings.sha), {
    sha: settings.sha, parent: settings.record.afterOutcome, record: settings.record,
  });
}

export async function confirmBlockedAlternative(read = get) {
  await requirePrepared(read);
  const alternative = settings.nextProbe;
  const result = await checkWriteSlot(alternative, read);
  assert.equal(result.unresolved, true);
  assert.equal(result.candidateOwnsSlot, false);
  return true;
}
