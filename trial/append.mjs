import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chain, get, ledger, readTip, repository, repositoryId, verifyBase,
  verifyLedger, verifySourceRuns } from './record.mjs';

const exec = promisify(execFile);
const remote = `https://github.com/${repository}.git`;
const helper = '!f() { printf "username=x-access-token\\npassword=%s\\n" "$PAGES_FIXTURE_INSTALLATION_TOKEN"; }; f';
const repairRef = 'refs/heads/pages-ledger-correction-08fe589d';
const prepRef = 'refs/heads/pages-ledger-corrected-prep-08fe589d';

function git(...args) {
  return exec('git', ['-c', 'credential.helper=', ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Pages sandbox fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Pages sandbox fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: chain.writtenAt, GIT_COMMITTER_DATE: chain.writtenAt },
    timeout: 30_000,
  });
}

async function append(entries, expected) {
  const target = entries.at(-1).sha;
  const tip = await readTip();
  if (tip === target) return;
  assert.equal(tip, expected);
  await git('fetch', '--no-tags', remote, ledger);
  for (const entry of entries) {
    const commit = await git('commit-tree', chain.tree, '-p', entry.parent, '-m', JSON.stringify(entry.record));
    assert.equal(commit.stdout.trim(), entry.sha);
  }
  await git('-c', `credential.helper=${helper}`, 'push', '--porcelain',
    `--force-with-lease=${ledger}:${expected}`, remote, `${target}:${ledger}`);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const current = await readTip();
      if (current === target) return;
      if (current !== expected) break;
    } catch { /* Unknown read state permits only another GET. */ }
    if (attempt < 7) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error('Unconfirmed CAS');
}

let phase = 'installation';
try {
  const token = process.env.PAGES_FIXTURE_INSTALLATION_TOKEN;
  const ref = process.env.GITHUB_REF;
  assert.ok(ref === repairRef || ref === prepRef);
  assert.ok(token);
  assert.equal(process.env.PAGES_FIXTURE_INSTALLATION_ID, '190231421');
  const scope = await get('/installation/repositories?per_page=100', token);
  assert.equal(scope.total_count, 1);
  assert.deepEqual(scope.repositories.map(({ id, full_name }) => [id, full_name]), [[repositoryId, repository]]);

  phase = 'fixed-source-evidence';
  await Promise.all([verifyBase(), verifySourceRuns()]);
  if (ref === repairRef) {
    phase = 'repair-cas';
    await append([chain.correction, chain.abort], chain.blockedPrep);
    await verifyLedger(false);
    console.log('repair_readback true');
  } else {
    phase = 'repaired-base';
    const tip = await readTip();
    if (tip === chain.abort.sha) await verifyLedger(false);
    else {
      assert.equal(tip, chain.prep.sha);
      await verifyLedger(true);
    }
    phase = 'fresh-prep-cas';
    await append([chain.prep], chain.abort.sha);
    await verifyLedger(true);
    console.log('fresh_prep_readback true');
  }
} catch {
  console.log(phase + ' false');
  process.exitCode = 1;
}
