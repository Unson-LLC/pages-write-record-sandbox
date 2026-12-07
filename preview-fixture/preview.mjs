import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleDigest, bundleUrl } from './pin-wrangler.mjs';

const REPOSITORY = 'Unson-LLC/pages-write-record-sandbox';
const REPOSITORY_ID = 1487631203;
const WORKFLOW_REF = 'refs/heads/pages-preview-check-1b402ac0';
const PRODUCTION_REF = 'reserved-no-production-upload';
const INTENT_COMMIT = 'a79a8b91c174e8d02eea95f1fe4e3e8f27c5829a';
const PRIOR_OUTCOME = 'f6f6142c9f3d2b7e4a7812a1326575dcd2c44628';
const PRIOR_INTENT_ID = '37a9c27b-c39d-4908-8516-ae7aae44f9d9';
const PRIOR_PROJECT = 'record-preview-' + PRIOR_INTENT_ID.replaceAll('-', '');
const PRIOR_BRANCH = 'check-' + PRIOR_INTENT_ID;
const PRIOR_DIGEST = '521c99b3af53c64aa80731ae2373cc21e750fd50d0a1cda83fdb8fd17d0e12a7';
const GITHUB = 'https://api.github.com/repos/' + REPOSITORY;
const API = 'https://api.cloudflare.com/client/v4';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const FIXTURE = Object.freeze({
  sha: '5541541a27b3d68bdb28f4f5ed793184a4bfb55a',
  runId: 70001881,
  attempt: 1,
  intentId: '1b402ac0-5dc5-4a2b-9ac0-aab20b81d965',
  artifactDigest: '275bd08b9501ce408b671d3c864d7bc8b3fd69f28cda35ec23906cdff9fff60d',
});

const digest = (data) => createHash('sha256').update(data).digest('hex');
const project = PRIOR_PROJECT;
const preview = 'check-' + FIXTURE.intentId;
const marker = 'pages-intent:' + FIXTURE.intentId;
const projectPath = '/pages/projects/' + project;
const expectedBuild = 'Build ' + FIXTURE.sha.slice(0, 12) + ' · main';

function requireCondition(condition) {
  if (!condition) throw new Error('fixture condition failed');
}

export function isolatedPush(env, event, checkoutSha) {
  return env.GITHUB_REPOSITORY === REPOSITORY &&
    env.GITHUB_REPOSITORY_ID === String(REPOSITORY_ID) &&
    env.GITHUB_REF === WORKFLOW_REF &&
    env.GITHUB_EVENT_NAME === 'push' &&
    env.GITHUB_RUN_ATTEMPT === '1' &&
    event.repository?.id === REPOSITORY_ID &&
    event.ref === WORKFLOW_REF &&
    event.created === true &&
    event.deleted === false &&
    event.forced === false &&
    event.before === '0'.repeat(40) &&
    /^[0-9a-f]{40}$/u.test(checkoutSha) &&
    event.after === env.GITHUB_SHA &&
    checkoutSha === env.GITHUB_SHA;
}

function checkIntent(receipt) {
  requireCondition(receipt.ref?.ref === 'refs/heads/pages-ledger-connection' &&
    receipt.ref.object?.sha === INTENT_COMMIT && receipt.ref.object.type === 'commit');
  requireCondition(receipt.commit?.sha === INTENT_COMMIT && receipt.commit.parents?.length === 1 &&
    receipt.commit.parents[0]?.sha === PRIOR_OUTCOME);
  const intent = JSON.parse(receipt.commit.message);
  requireCondition(intent.v === 1 && intent.kind === 'intent' && intent.source === 'push' &&
    intent.after === FIXTURE.sha && intent.afterCfDigest === PRIOR_DIGEST);
  for (const [key, value] of Object.entries(FIXTURE)) {
    requireCondition(intent[key] === value);
  }
}

async function completeList(read, path, maximum = 1) {
  const query = (page) => path + '?page=' + page + '&per_page=3';
  const first = await read(query(1));
  requireCondition(Array.isArray(first.result) && first.result.length <= maximum);
  if (first.result_info?.page !== undefined) requireCondition(first.result_info.page === 1);
  if (first.result_info?.total_count !== undefined) {
    requireCondition(first.result_info.total_count === first.result.length &&
      (first.result_info.total_pages ?? 1) <= 1);
  } else {
    const second = await read(query(2));
    requireCondition(Array.isArray(second.result) && second.result.length === 0);
    if (second.result_info?.page !== undefined) requireCondition(second.result_info.page === 2);
  }
  return first.result;
}

function verifyProject(item) {
  requireCondition(item?.name === project && item.production_branch === PRODUCTION_REF &&
    item.subdomain === project + '.pages.dev' && typeof item.id === 'string' &&
    item.id.length > 0 && !item.source);
  return item.id;
}

function classifyDeployments(entries, projectId, priorFingerprint) {
  const priorIndex = entries.findIndex((entry) => typeof entry?.id === 'string' &&
    UUID.test(entry.id.toLowerCase()) && digest(entry.id.toLowerCase()) === priorFingerprint);
  requireCondition(priorIndex !== -1);
  const previous = entries[priorIndex];
  const trigger = previous.deployment_trigger;
  requireCondition(previous.project_id === projectId && previous.project_name === project &&
    previous.environment === 'preview' && trigger?.type === 'ad_hoc' &&
    trigger.metadata?.branch === PRIOR_BRANCH && trigger.metadata.branch !== preview &&
    trigger.metadata.commit_message === 'pages-intent:' + PRIOR_INTENT_ID &&
    trigger.metadata.commit_hash === FIXTURE.sha && previous.latest_stage?.name === 'deploy' &&
    previous.latest_stage.status === 'success');
  return entries.find((_, index) => index !== priorIndex);
}

function securePreviewUrl(value, suffix, validLabel) {
  requireCondition(typeof value === 'string');
  const parts = /^https:\/\/([a-z0-9-]+)([.][a-z0-9.-]+)\/?$/u.exec(value);
  requireCondition(parts?.[0] === value && parts[2] === suffix && validLabel.test(parts[1]));
  return { canonical: new URL(value), label: parts[1] };
}

function previewUrls(deployment) {
  const suffix = '.' + project + '.pages.dev';
  const direct = securePreviewUrl(deployment.url, suffix, /^[0-9a-f]{8,40}$/u);
  if (Array.isArray(deployment.aliases) && deployment.aliases.length === 0) return null;
  requireCondition(Array.isArray(deployment.aliases) && deployment.aliases.length === 1);
  const publish = securePreviewUrl(deployment.aliases[0], suffix,
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u);
  // This fixture already uses a DNS-safe branch. Allow an API-returned prefix
  // only when it retains at least 12 random hex digits from its intent.
  const retainedEntropy = publish.label.slice('check-'.length).replaceAll('-', '');
  requireCondition(preview.startsWith(publish.label) && retainedEntropy.length >= 12 &&
    direct.canonical.hostname !== publish.canonical.hostname);
  return [direct.canonical, publish.canonical];
}

function verifyDeployment(deployment, projectId) {
  const data = deployment.deployment_trigger?.metadata;
  requireCondition(deployment.project_id === projectId && deployment.project_name === project &&
    deployment.environment === 'preview' &&
    deployment.deployment_trigger?.type === 'ad_hoc' &&
    data?.branch === preview &&
    data.commit_message === marker &&
    data.commit_hash === FIXTURE.sha);
  const id = deployment.id.toLowerCase();
  requireCondition(UUID.test(id) && id.length === 36);
  const stage = deployment.latest_stage;
  requireCondition(!['failure', 'canceled', 'skipped'].includes(stage?.status));
  if (stage?.name !== 'deploy' || stage.status !== 'success') return null;
  requireCondition(Number.isFinite(Date.parse(stage.ended_on)));
  const urls = previewUrls(deployment);
  return urls ? { id, urls, ended: stage.ended_on } : null;
}

function matchesBuild(html) {
  const markers = html.match(/Build [0-9a-f]{12} · [a-z0-9-]+/gu);
  return markers?.length === 1 && markers[0] === expectedBuild;
}

export async function observe(io, limit = 18, priorFingerprint = PRIOR_DIGEST) {
  let attemptedWrite = false;
  const finish = (terminalState) => ({ terminalState, observedAt: new Date(io.now()).toISOString() });
  try {
    checkIntent(await io.intent());
    requireCondition(digest(io.artifact()) === FIXTURE.artifactDigest);
    const expectedIndexDigest = await io.prepare();
    requireCondition(typeof expectedIndexDigest === 'string' && /^[0-9a-f]{64}$/u.test(expectedIndexDigest));
    const verified = (await io.verify()).result;
    requireCondition(verified?.status === 'active' &&
      Date.parse(verified.expires_on) - io.now() > 5 * 60 * 1000 &&
      (!verified.not_before || Date.parse(verified.not_before) <= io.now()));
    const [listedProject] = await completeList(io.read, '/pages/projects');
    const projectId = verifyProject(listedProject);
    requireCondition(verifyProject((await io.read(projectPath)).result) === projectId);
    const deploymentPath = projectPath + '/deployments';
    async function currentCandidate(maximum) {
      return classifyDeployments(await completeList(io.read, deploymentPath, maximum),
        projectId, priorFingerprint);
    }
    requireCondition(await currentCandidate(1) === undefined);
    checkIntent(await io.intent());

    attemptedWrite = true;
    await io.deploy({ project, preview, sha: FIXTURE.sha, marker });

    for (let attempt = 0; attempt < limit; attempt += 1) {
      const deployment = await currentCandidate(2);
      const match = deployment ? verifyDeployment(deployment, projectId) : null;
      if (match) {
        const pages = await Promise.all(match.urls.map(io.html));
        if (pages.every((page) => Buffer.isBuffer(page) && digest(page) === expectedIndexDigest &&
          matchesBuild(page.toString('utf8')))) {
          const latest = await currentCandidate(2);
          const confirmed = latest ? verifyDeployment(latest, projectId) : null;
          requireCondition(confirmed?.id === match.id && confirmed.ended === match.ended &&
            confirmed.urls.every((url, index) => url.href === match.urls[index].href));
          return { ...finish('success'), deploymentFingerprint: digest(match.id) };
        }
      }
      if (attempt + 1 < limit) await io.sleep();
    }
  } catch {
    // API bodies, provider errors, command arguments, and URLs stay in memory.
  }
  return finish(attemptedWrite ? 'unconfirmed' : 'blocked');
}

function runQuiet(command, args, options = {}) {
  const result = spawnSync(command, args, {
    ...options,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  requireCondition(result.status === 0 && !result.error);
}

async function getJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  requireCondition(response.ok);
  return response.json();
}

async function cli() {
  const env = process.env;
  let dir;
  try {
    const git = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    requireCondition(git.status === 0 && isolatedPush(env, JSON.parse(readFileSync(env.GITHUB_EVENT_PATH)), git.stdout.trim()));
    const account = env.CLOUDFLARE_ACCOUNT_ID;
    const token = env.CLOUDFLARE_API_TOKEN;
    requireCondition(typeof account === 'string' && /^[0-9a-f]{32}$/u.test(account) && account.length === 32 &&
      typeof token === 'string' && /^[A-Za-z0-9_-]{20,256}$/u.test(token));
    const archive = fileURLToPath(new URL('./site.tar', import.meta.url));
    const wrapper = fileURLToPath(new URL('./node_modules/wrangler/bin/wrangler.js', import.meta.url));
    const version = JSON.parse(readFileSync(new URL('./node_modules/wrangler/package.json', import.meta.url)));
    requireCondition(version.version === '4.37.1' &&
      bundleDigest(readFileSync(bundleUrl)) === '2746a7b48549a693f8a62c86234c42704785212c2ab3e3b1f54268d7d0b74851');

    async function cloud(path) {
      const response = await getJson(API + path, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + token },
      });
      requireCondition(response.success === true);
      return response;
    }
    const accountPath = '/accounts/' + account;
    const result = await observe({
      intent: async () => ({
        ref: await getJson(GITHUB + '/git/ref/heads/pages-ledger-connection'),
        commit: await getJson(GITHUB + '/git/commits/' + INTENT_COMMIT),
      }),
      artifact: () => readFileSync(archive),
      prepare: () => {
        dir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'pages-preview-'));
        // The exact archive digest is checked before extraction.
        runQuiet('tar', ['-xf', archive, '-C', dir, '--', 'index.html'], { timeout: 10_000 });
        const index = readFileSync(join(dir, 'index.html'));
        requireCondition(statSync(join(dir, 'index.html')).isFile() && matchesBuild(index.toString('utf8')));
        return digest(index);
      },
      verify: () => cloud('/user/tokens/verify'),
      read: (path) => cloud(accountPath + path),
      deploy: ({ project: name, preview: branch, sha, marker: message }) => {
        runQuiet(process.execPath, [
          wrapper, 'pages', 'deploy', dir, '--project-name', name, '--branch', branch,
          '--commit-hash', sha, '--commit-message', message, '--commit-dirty=true',
        ], {
          cwd: dir,
          timeout: 165_000,
          killSignal: 'SIGKILL',
          env: {
            PATH: env.PATH, HOME: dir, CI: 'true', NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false',
            CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token,
          },
        });
      },
      html: async (url) => {
        const response = await fetch(url, {
          headers: { 'Cache-Control': 'no-cache' },
          redirect: 'error',
          signal: AbortSignal.timeout(6_000),
        });
        return response.ok ? Buffer.from(await response.arrayBuffer()) : Buffer.alloc(0);
      },
      now: Date.now,
      sleep: () => new Promise((resolve) => setTimeout(resolve, 3_000)),
    });
    console.log(JSON.stringify(result));
    process.exitCode = result.terminalState === 'success' ? 0 : 1;
  } catch {
    console.log(JSON.stringify({ terminalState: 'blocked', observedAt: new Date().toISOString() }));
    process.exitCode = 1;
  } finally {
    if (dir) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* Do not emit private cleanup details. */ }
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await cli();
