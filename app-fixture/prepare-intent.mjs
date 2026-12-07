import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const repo = 'Unson-LLC/pages-write-record-sandbox';
const remote = `https://github.com/${repo}.git`;
const api = `https://api.github.com/repos/${repo}`;
const branch = 'pages-ledger-connection';
const ref = `refs/heads/${branch}`;
const parent = 'f6f6142c9f3d2b7e4a7812a1326575dcd2c44628';
const preparedHead = 'a79a8b91c174e8d02eea95f1fe4e3e8f27c5829a';
const preparedAt = '2026-12-07T22:16:55Z';
const prepared = {"v":1,"kind":"intent","runId":70001881,"attempt":1,"sha":"5541541a27b3d68bdb28f4f5ed793184a4bfb55a","intentId":"1b402ac0-5dc5-4a2b-9ac0-aab20b81d965","artifactDigest":"275bd08b9501ce408b671d3c864d7bc8b3fd69f28cda35ec23906cdff9fff60d","source":"push","after":"5541541a27b3d68bdb28f4f5ed793184a4bfb55a","afterCfDigest":"521c99b3af53c64aa80731ae2373cc21e750fd50d0a1cda83fdb8fd17d0e12a7"};
const appHelper = '!f() { printf "username=x-access-token\\npassword=%s\\n" "$PAGES_FIXTURE_INSTALLATION_TOKEN"; }; f';

function git(...args) {
  return exec('git', ['-c', 'credential.helper=', ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Pages sandbox fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Pages sandbox fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: preparedAt,
      GIT_COMMITTER_DATE: preparedAt,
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

async function readPrepared(head, tree) {
  const commit = await read(`${api}/git/commits/${head}`);
  assert.equal(commit.sha, head);
  assert.deepEqual(commit.parents.map((commit) => commit.sha), [parent]);
  assert.equal(commit.tree.sha, tree);
  assert.deepEqual(JSON.parse(commit.message), prepared);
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
  assert.equal(record.kind, 'outcome');
  assert.equal(record.result, 'success');
  assert.equal(record.cfStage, 'deploy/success');
  assert.equal(record.intentId, '37a9c27b-c39d-4908-8516-ae7aae44f9d9');
  assert.equal(record.sha, prepared.after);
  assert.equal(record.cfDigest, prepared.afterCfDigest);

  step = 'compare-and-append';
  const before = await tip();
  if (before !== parent) {
    assert.equal(before, preparedHead);
    await readPrepared(before, intent.tree.sha);
    console.log(`PASS existing exact prep read back ${before}`);
  } else {
    await git('fetch', '--no-tags', remote, ref);
    const tree = (await git('rev-parse', `${parent}^{tree}`)).stdout.trim();
    assert.equal(tree, intent.tree.sha);
    const head = (await git('commit-tree', tree, '-p', parent, '-m', JSON.stringify(prepared))).stdout.trim();
    assert.equal(head, preparedHead);
    await git('-c', `credential.helper=${appHelper}`, 'push', '--porcelain',
      `--force-with-lease=${ref}:${parent}`, remote, `${head}:${ref}`);
    step = 'public-rest-readback';
    // Repeat only public GETs to allow the read replica to catch up after push.
    let confirmed = false;
    for (let check = 0; check < 8; check += 1) {
      try {
        const current = await tip();
        if (current !== parent && current !== head) break;
        if (current === head) {
          await readPrepared(head, tree);
          confirmed = true;
          break;
        }
      } catch {
        // A missing read never authorizes another push.
      }
      if (check < 7) await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    assert.equal(confirmed, true);
    console.log(`PASS exact prep appended and read back ${head}`);
  }
} catch {
  console.error(`FAIL fixture phase ${step}`);
  process.exitCode = 1;
}
