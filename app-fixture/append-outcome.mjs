import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const repo = 'Unson-LLC/pages-write-record-sandbox';
const remote = `https://github.com/${repo}.git`;
const api = `https://api.github.com/repos/${repo}`;
const branch = 'pages-ledger-connection';
const ref = `refs/heads/${branch}`;
const parent = 'f36f11daeca35c7a4887512f9e7c23695088391f';
const identity = {
  intentId: '37a9c27b-c39d-4908-8516-ae7aae44f9d9',
  runId: 70001843,
  attempt: 1,
  sha: '5541541a27b3d68bdb28f4f5ed793184a4bfb55a',
  artifactDigest: '275bd08b9501ce408b671d3c864d7bc8b3fd69f28cda35ec23906cdff9fff60d',
};
const outcome = {
  v: 1,
  kind: 'outcome',
  result: 'success',
  ...identity,
  cfDigest: '521c99b3af53c64aa80731ae2373cc21e750fd50d0a1cda83fdb8fd17d0e12a7',
  cfStage: 'deploy/success',
  observedAt: '2026-12-07T22:08:40Z',
};
const appHelper = '!f() { printf "username=x-access-token\\npassword=%s\\n" "$PAGES_FIXTURE_INSTALLATION_TOKEN"; }; f';

function git(...args) {
  return exec('git', ['-c', 'credential.helper=', ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Pages sandbox fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Pages sandbox fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: outcome.observedAt,
      GIT_COMMITTER_DATE: outcome.observedAt,
      GIT_TERMINAL_PROMPT: '0',
    },
    timeout: 30_000,
  });
}

async function read(url, authorization) {
  const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  if (authorization) headers.authorization = `Bearer ${authorization}`;
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200);
  return response.json();
}

async function tip() {
  const data = await read(`${api}/git/ref/heads/${branch}`);
  assert.equal(data.ref, ref);
  assert.equal(data.object.type, 'commit');
  assert.match(data.object.sha, /^[0-9a-f]{40}$/u);
  return data.object.sha;
}

async function readOutcome(head, tree) {
  const commit = await read(`${api}/git/commits/${head}`);
  assert.equal(commit.sha, head);
  assert.deepEqual(commit.parents.map((commit) => commit.sha), [parent]);
  assert.equal(commit.tree.sha, tree);
  assert.deepEqual(JSON.parse(commit.message), outcome);
}

let step = 'installation';
try {
  const token = process.env.PAGES_FIXTURE_INSTALLATION_TOKEN;
  assert.ok(token);
  assert.equal(process.env.PAGES_FIXTURE_INSTALLATION_ID, '190231421');
  const scope = await read('https://api.github.com/installation/repositories?per_page=100', token);
  assert.equal(scope.total_count, 1);
  assert.deepEqual(scope.repositories.map(({ id, full_name }) => [id, full_name]), [[1487631203, repo]]);

  step = 'fixed-parent';
  const intent = await read(`${api}/git/commits/${parent}`);
  assert.equal(intent.sha, parent);
  const record = JSON.parse(intent.message);
  assert.equal(record.v, 1);
  assert.equal(record.kind, 'intent');
  for (const [key, value] of Object.entries(identity)) assert.equal(record[key], value);

  step = 'compare-and-append';
  const before = await tip();
  if (before !== parent) {
    await readOutcome(before, intent.tree.sha);
    console.log(`PASS existing exact outcome read back ${before}`);
  } else {
    await git('fetch', '--no-tags', remote, ref);
    const tree = (await git('rev-parse', `${parent}^{tree}`)).stdout.trim();
    assert.equal(tree, intent.tree.sha);
    const head = (await git('commit-tree', tree, '-p', parent, '-m', JSON.stringify(outcome))).stdout.trim();
    assert.match(head, /^[0-9a-f]{40}$/u);
    await git('-c', `credential.helper=${appHelper}`, 'push', '--porcelain',
      `--force-with-lease=${ref}:${parent}`, remote, `${head}:${ref}`);
    step = 'public-rest-readback';
    assert.equal(await tip(), head);
    await readOutcome(head, tree);
    console.log(`PASS exact outcome appended and read back ${head}`);
  }
} catch {
  console.error(`FAIL fixture phase ${step}`);
  process.exitCode = 1;
}
