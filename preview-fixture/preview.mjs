import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleDigest, bundleUrl } from './pin-wrangler.mjs';

const REPOSITORY = 'Unson-LLC/pages-write-record-sandbox';
const REPOSITORY_ID = 1487631203;
const WORKFLOW_REF = 'refs/heads/pages-preview-check-37a9c27b';
const PRODUCTION_REF = 'reserved-no-production-upload';
const INTENT_COMMIT = 'f36f11daeca35c7a4887512f9e7c23695088391f';
const API = 'https://api.cloudflare.com/client/v4';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const FIXTURE = Object.freeze({
  sha: '5541541a27b3d68bdb28f4f5ed793184a4bfb55a',
  runId: 70001843,
  attempt: 1,
  intentId: '37a9c27b-c39d-4908-8516-ae7aae44f9d9',
  artifactDigest: '275bd08b9501ce408b671d3c864d7bc8b3fd69f28cda35ec23906cdff9fff60d',
});

const digest = (data) => createHash('sha256').update(data).digest('hex');
const project = 'record-preview-' + FIXTURE.intentId.replaceAll('-', '');
const preview = 'check-' + FIXTURE.intentId;
const marker = 'pages-intent:' + FIXTURE.intentId;
const projectPath = '/pages/projects/' + project;
const alias = preview + '.' + project + '.pages.dev';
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
  requireCondition(receipt.sha === INTENT_COMMIT);
  const intent = JSON.parse(receipt.message);
  requireCondition(intent.v === 1 && intent.kind === 'intent');
  for (const [key, value] of Object.entries(FIXTURE)) {
    requireCondition(intent[key] === value);
  }
}

async function onlyPage(read, path) {
  const query = (page) => path + '?page=' + page + '&per_page=2';
  const first = await read(query(1));
  requireCondition(Array.isArray(first.result) && first.result.length <= 1);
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
    item.subdomain === project + '.pages.dev' &&
    !item.source && !item.canonical_deployment && !item.latest_deployment);
}

function previewUrls(deployment) {
  const direct = new URL(deployment.url);
  const publish = new URL('https://' + alias + '/');
  const suffix = '.' + project + '.pages.dev';
  const prefix = direct.hostname.slice(0, -suffix.length);
  requireCondition(direct.protocol === 'https:' && direct.hostname.endsWith(suffix) &&
    /^[0-9a-f]{8,40}$/u.test(prefix) && direct.hostname !== publish.hostname &&
    !direct.username && !direct.password && !direct.port &&
    direct.pathname === '/' && !direct.search && !direct.hash);
  if (!deployment.aliases?.some((value) =>
    value === publish.href || value === publish.origin || value === publish.hostname)) return null;
  return [direct, publish];
}

function verifyDeployment(deployment) {
  const data = deployment.deployment_trigger?.metadata;
  requireCondition(deployment.environment === 'preview' &&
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

export async function observe(io, limit = 18) {
  let attemptedWrite = false;
  const finish = (terminalState) => ({ terminalState, observedAt: new Date(io.now()).toISOString() });
  try {
    checkIntent(await io.intent());
    requireCondition(digest(io.artifact()) === FIXTURE.artifactDigest);
    await io.prepare();
    const verified = (await io.verify()).result;
    requireCondition(verified?.status === 'active' &&
      Date.parse(verified.expires_on) - io.now() > 5 * 60 * 1000 &&
      (!verified.not_before || Date.parse(verified.not_before) <= io.now()));
    requireCondition((await onlyPage(io.read, '/pages/projects')).length === 0);

    attemptedWrite = true;
    verifyProject((await io.create(project, PRODUCTION_REF)).result);
    verifyProject((await io.read(projectPath)).result);
    requireCondition((await onlyPage(io.read, projectPath + '/deployments')).length === 0);
    await io.deploy({ project, preview, sha: FIXTURE.sha, marker });

    for (let attempt = 0; attempt < limit; attempt += 1) {
      const [deployment] = await onlyPage(io.read, projectPath + '/deployments');
      const match = deployment ? verifyDeployment(deployment) : null;
      if (match) {
        const pages = await Promise.all(match.urls.map(io.html));
        if (pages.every(matchesBuild)) {
          const [latest] = await onlyPage(io.read, projectPath + '/deployments');
          const confirmed = latest ? verifyDeployment(latest) : null;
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

    async function cloud(path, body) {
      const response = await getJson(API + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      requireCondition(response.success === true);
      return response;
    }
    const accountPath = '/accounts/' + account;
    const result = await observe({
      intent: () => getJson('https://api.github.com/repos/' + REPOSITORY + '/git/commits/' + INTENT_COMMIT),
      artifact: () => readFileSync(archive),
      prepare: () => {
        dir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'pages-preview-'));
        // The exact archive digest is checked before extraction.
        runQuiet('tar', ['-xf', archive, '-C', dir, '--', 'index.html'], { timeout: 10_000 });
        requireCondition(statSync(join(dir, 'index.html')).isFile() &&
          matchesBuild(readFileSync(join(dir, 'index.html'), 'utf8')));
      },
      verify: () => cloud('/user/tokens/verify'),
      read: (path) => cloud(accountPath + path),
      create: (name, productionBranch) =>
        cloud(accountPath + '/pages/projects', { name, production_branch: productionBranch }),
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
        return response.ok ? response.text() : '';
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
