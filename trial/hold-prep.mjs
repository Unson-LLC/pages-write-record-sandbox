import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { settings, verifyBaseOutcome } from './hold-ledger.mjs';

const exec = promisify(execFile);
const repo = 'Unson-LLC/pages-write-record-sandbox';
const remote = `https://github.com/${repo}.git`;
const api = `https://api.github.com/repos/${repo}`;
const branch = 'pages-ledger-connection';
const ref = `refs/heads/${branch}`;
const parent = settings.record.afterOutcome;
const preparedHead = settings.sha;
const preparedAt = settings.writtenAt;
const prepared = settings.record;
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
  await verifyBaseOutcome();
  const intent = await read(`${api}/git/commits/${parent}`);
  assert.equal(intent.sha, parent);
  const record = JSON.parse(intent.message);
  assert.equal(record.v, 1);
  assert.equal(record.kind, 'outcome');
  assert.equal(record.result, 'success');
  assert.equal(record.cfStage, 'deploy/success');
  assert.equal(record.intentId, '08fe589d-4b58-4f67-b6b2-2de4bdd9adf6');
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
