import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPOSITORY = 'Unson-LLC/pages-write-record-sandbox';
const REPOSITORY_ID = '1487631203';
const DIAGNOSTIC_REF = 'refs/heads/pages-preview-diagnostic-1b402ac0';
const GITHUB = 'https://api.github.com/repos/' + REPOSITORY;
const CLOUDFLARE = 'https://api.cloudflare.com/client/v4';
const ORIGINAL_RUN = 47933451822;
const ORIGINAL_HEAD = '4bc2e30707b355d1ea03c84b36d6a20c5d8d978d';
const LEDGER_REF = 'refs/heads/pages-ledger-connection';
const PREP = 'a79a8b91c174e8d02eea95f1fe4e3e8f27c5829a';
const PREVIOUS_OUTCOME = 'f6f6142c9f3d2b7e4a7812a1326575dcd2c44628';
const PREVIOUS_INTENT = '37a9c27b-c39d-4908-8516-ae7aae44f9d9';
const PREVIOUS_DIGEST = '521c99b3af53c64aa80731ae2373cc21e750fd50d0a1cda83fdb8fd17d0e12a7';
const FIXTURE_SHA = '5541541a27b3d68bdb28f4f5ed793184a4bfb55a';
const ARTIFACT_DIGEST = '275bd08b9501ce408b671d3c864d7bc8b3fd69f28cda35ec23906cdff9fff60d';
const PROJECT = 'record-preview-' + PREVIOUS_INTENT.replaceAll('-', '');
const RESERVED_BRANCH = 'reserved-no-production-upload';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const hash = (value) => createHash('sha256').update(value).digest('hex');

async function get(url, headers = {}) {
  const response = await fetch(url, {
    method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error('GET failed');
  return response.json();
}

export async function diagnose({ github, cloudflare, archive, now }) {
  const checks = {};
  function check(label, condition) {
    checks[label] = Boolean(condition);
    return checks[label];
  }

  async function read(label, request) {
    try {
      const payload = await request();
      check(label, payload && typeof payload === 'object');
      return payload;
    } catch {
      check(label, false);
      return undefined;
    }
  }

  const run = await read('original_run_get', () => github('/actions/runs/' + ORIGINAL_RUN));
  check('original_run_identity', run?.head_sha === ORIGINAL_HEAD && run.run_attempt === 1 &&
    run.event === 'push' && run.head_branch === 'pages-preview-check-1b402ac0');
  const ref = await read('ledger_ref_get', () => github('/git/ref/heads/pages-ledger-connection'));
  check('ledger_ref_points_to_prep', ref?.ref === LEDGER_REF && ref.object?.type === 'commit' &&
    ref.object.sha === PREP);
  const prepared = await read('ledger_commit_get', () => github('/git/commits/' + PREP));
  check('ledger_parent_and_commit', prepared?.sha === PREP && prepared.parents?.length === 1 &&
    prepared.parents[0]?.sha === PREVIOUS_OUTCOME);
  let record;
  try { record = JSON.parse(prepared?.message); } catch { /* No values in diagnostics. */ }
  check('ledger_record', record?.v === 1 && record.kind === 'intent' && record.source === 'push' &&
    record.runId === 70001881 && record.attempt === 1 &&
    record.intentId === '1b402ac0-5dc5-4a2b-9ac0-aab20b81d965' && record.sha === FIXTURE_SHA &&
    record.artifactDigest === ARTIFACT_DIGEST && record.after === FIXTURE_SHA &&
    record.afterCfDigest === PREVIOUS_DIGEST);
  check('artifact_digest', Buffer.isBuffer(archive) && hash(archive) === ARTIFACT_DIGEST);
  const buildMarkers = archive?.toString('utf8').match(/Build [0-9a-f]{12} · [a-z0-9-]+/gu);
  check('artifact_build_marker', buildMarkers?.length === 1 &&
    buildMarkers[0] === 'Build ' + FIXTURE_SHA.slice(0, 12) + ' · main');

  if (!cloudflare) return checks;
  const token = await read('token_verify_get', () => cloudflare('/user/tokens/verify', false));
  check('token_active', token?.result?.status === 'active');
  const expires = Date.parse(token?.result?.expires_on);
  const originalAt = Date.parse('2026-12-07T22:23:15Z');
  check('token_expiry_recognized', Number.isFinite(expires));
  check('token_ttl_at_original_preflight', expires - originalAt > 5 * 60 * 1000);
  check('token_ttl_at_diagnostic', expires - now > 5 * 60 * 1000);
  check('token_not_before_at_original_preflight', token?.result &&
    (!token.result.not_before || Date.parse(token.result.not_before) <= originalAt));

  async function checkList(name, path) {
    const response = await read(name + '_get', () => cloudflare(path + '?page=1&per_page=3'));
    const rows = response?.result;
    check(name + '_one_item', Array.isArray(rows) && rows.length === 1);
    const info = response?.result_info;
    let complete = (info?.page === undefined || info.page === 1) && Array.isArray(rows);
    if (complete && info?.total_count !== undefined) {
      complete = info.total_count === rows.length && (info.total_pages ?? 1) <= 1;
    } else if (complete) {
      const second = await read(name + '_page_2_get', () => cloudflare(path + '?page=2&per_page=3'));
      complete = Array.isArray(second?.result) && second.result.length === 0 &&
        (second.result_info?.page === undefined || second.result_info.page === 2);
    }
    check(name + '_complete', complete);
    return Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
  }

  function projectChecks(label, item) {
    check(label + '_name', item?.name === PROJECT);
    check(label + '_reserved_branch', item?.production_branch === RESERVED_BRANCH);
    check(label + '_subdomain', item?.subdomain === PROJECT + '.pages.dev');
    check(label + '_id_present', typeof item?.id === 'string' && item.id.length > 0);
    check(label + '_no_source', item && !item.source);
  }

  const listed = await checkList('projects', '/pages/projects');
  projectChecks('listed_project', listed);
  const path = '/pages/projects/' + PROJECT;
  const detail = await read('project_detail_get', () => cloudflare(path));
  projectChecks('detail_project', detail?.result);
  check('project_id_consistent', typeof listed?.id === 'string' && listed.id === detail?.result?.id);

  const deployment = await checkList('deployments', path + '/deployments');
  const id = typeof deployment?.id === 'string' ? deployment.id.toLowerCase() : '';
  check('previous_deployment_fingerprint', uuid.test(id) && hash(id) === PREVIOUS_DIGEST);
  check('previous_deployment_project_id', typeof listed?.id === 'string' && deployment?.project_id === listed.id);
  check('previous_deployment_project_name', deployment?.project_name === PROJECT);
  check('previous_deployment_preview', deployment?.environment === 'preview');
  check('previous_deployment_trigger', deployment?.deployment_trigger?.type === 'ad_hoc');
  const metadata = deployment?.deployment_trigger?.metadata;
  check('previous_deployment_branch', metadata?.branch === 'check-' + PREVIOUS_INTENT);
  check('previous_deployment_intent', metadata?.commit_message === 'pages-intent:' + PREVIOUS_INTENT);
  check('previous_deployment_sha', metadata?.commit_hash === FIXTURE_SHA);
  check('previous_deployment_terminal', deployment?.latest_stage?.name === 'deploy' &&
    deployment.latest_stage.status === 'success');
  return checks;
}

async function cli() {
  const env = process.env;
  const githubOnly = process.argv.length === 3 && process.argv[2] === '--github-only';
  let local;
  try {
    const archive = readFileSync(new URL('./site.tar', import.meta.url));
    local = { github: (path) => get(GITHUB + path), archive, now: Date.now() };
    if (!githubOnly) {
      const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH));
      const allowed = env.GITHUB_REPOSITORY === REPOSITORY && env.GITHUB_REPOSITORY_ID === REPOSITORY_ID &&
        env.GITHUB_REF === DIAGNOSTIC_REF && env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_RUN_ATTEMPT === '1' &&
        event.ref === DIAGNOSTIC_REF && String(event.repository?.id) === REPOSITORY_ID &&
        event.created === true && event.deleted === false && event.forced === false &&
        event.before === '0'.repeat(40) && event.after === env.GITHUB_SHA;
      console.log('diagnostic_event ' + Boolean(allowed));
      if (!allowed) return;
      const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
      const credentialShape = /^[0-9a-f]{32}$/u.test(account ?? '') && /^[A-Za-z0-9_-]{20,256}$/u.test(token ?? '');
      console.log('credential_shape ' + credentialShape);
      if (credentialShape) {
        local.cloudflare = async (path, scoped = true) => {
          const prefix = scoped ? '/accounts/' + account : '';
          const response = await get(CLOUDFLARE + prefix + path, { Authorization: 'Bearer ' + token });
          if (response.success !== true) throw new Error('Provider GET failed');
          return response;
        };
      }
    }
    const checks = await diagnose(local);
    for (const [name, value] of Object.entries(checks)) console.log(name + ' ' + value);
  } catch {
    console.log('diagnostic_completed false');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await cli();
