import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';

const exec = promisify(execFile);
const repository = 'Unson-LLC/pages-write-record-sandbox';
const remote = `https://github.com/${repository}.git`;
const main = 'refs/heads/pages-ledger';
const race = 'refs/heads/pages-ledger-race';
const missing = 'refs/heads/pages-ledger-missing';
const connection = 'refs/heads/pages-ledger-connection';
const base = '21adc06cbcc02cc4c014dd2722f1bd04621e2c16';
const raceBase = 'e7b724d8743baebf5ededc1294dce211e05a72db';
const connectionBase = 'f36f11daeca35c7a4887512f9e7c23695088391f';
const appHelper = '!f() { printf "username=x-access-token\\npassword=%s\\n" "$PAGES_FIXTURE_INSTALLATION_TOKEN"; }; f';
const identity = {
  GIT_AUTHOR_NAME: 'Pages sandbox fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Pages sandbox fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
  GIT_TERMINAL_PROMPT: '0',
};

function git(...args) {
  return exec('git', ['-c', 'credential.helper=', ...args], {
    env: { ...process.env, ...identity },
    timeout: 35_000,
  });
}

async function read(ref) {
  const { stdout } = await git('ls-remote', '--refs', remote, ref);
  if (stdout === '') return null;
  const [sha, returnedRef] = stdout.trim().split('\t');
  assert.match(sha, /^[0-9a-f]{40}$/u);
  assert.equal(returnedRef, ref);
  return sha;
}

async function child(parent, label) {
  const tree = (await git('rev-parse', `${parent}^{tree}`)).stdout.trim();
  const body = JSON.stringify({ kind: 'synthetic-writer-fixture', action: label, id: randomUUID() });
  return (await git('commit-tree', tree, '-p', parent, '-m', body)).stdout.trim();
}

async function push(ref, expected, sha) {
  try {
    await git('-c', `credential.helper=${appHelper}`, 'push', '--porcelain',
      `--force-with-lease=${ref}:${expected}`, remote, `${sha ?? ''}:${ref}`);
    return 'accepted';
  } catch (error) {
    const report = `${error.stdout ?? ''}\n${error.stderr ?? ''}`;
    if (/GH013|repository rule violations/iu.test(report)) return 'ruleset-rejected';
    if (/stale info|failed to update ref|cannot lock ref|fetch first/iu.test(report)) return 'stale';
    return 'other-error';
  }
}

let step = 'installation';
try {
  const token = process.env.PAGES_FIXTURE_INSTALLATION_TOKEN;
  assert.ok(token);
  assert.equal(process.env.PAGES_FIXTURE_INSTALLATION_ID, '190231421');
  const response = await fetch('https://api.github.com/installation/repositories?per_page=100', {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200);
  const scope = await response.json();
  assert.equal(scope.total_count, 1);
  assert.equal(scope.repositories.length, 1);
  assert.equal(scope.repositories[0].id, 1487631203);
  assert.equal(scope.repositories[0].full_name, repository);
  console.log('PASS installation limited to the synthetic repository');

  step = 'initial-refs';
  assert.deepEqual(await Promise.all([main, race, missing, connection].map(read)),
    [base, raceBase, null, connectionBase]);
  await git('fetch', '--no-tags', remote, main, race);

  step = 'append';
  const appended = await child(base, 'append');
  assert.equal(await push(main, base, appended), 'accepted');
  assert.equal(await read(main), appended);
  console.log(`PASS App fast-forward append ${appended}`);

  step = 'race';
  const contenders = await Promise.all([child(raceBase, 'race-a'), child(raceBase, 'race-b')]);
  const results = await Promise.all(contenders.map((candidate) => push(race, raceBase, candidate)));
  assert.deepEqual(results.toSorted(), ['accepted', 'stale']);
  const winner = contenders[results.indexOf('accepted')];
  assert.equal(await read(race), winner);
  console.log(`PASS exact-old concurrent update, one winner ${winner}`);

  step = 'rewind';
  assert.equal(await push(race, winner, raceBase), 'ruleset-rejected');
  assert.equal(await read(race), winner);
  console.log('PASS App rewind rejected by repository rules');

  step = 'delete';
  assert.equal(await push(race, winner, null), 'ruleset-rejected');
  assert.equal(await read(race), winner);
  console.log('PASS App deletion rejected by repository rules');

  step = 'missing-ref';
  assert.equal(await read(missing), null);
  assert.equal(await push(missing, raceBase, winner), 'stale');
  assert.equal(await read(missing), null);
  assert.equal(await read(connection), connectionBase);
  console.log('PASS missing ref remained absent and connection ref unchanged');
} catch {
  console.error(`FAIL fixture phase ${step}`);
  process.exitCode = 1;
}
