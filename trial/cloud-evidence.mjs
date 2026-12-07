import { strict as assert } from 'node:assert';
import { chain, sha256 } from './record.mjs';

export const previousIntent = chain.correction.record.intentId;
export const project = 'record-preview-' + previousIntent.replaceAll('-', '');
export const projectPath = '/pages/projects/' + project;
export const reservedBranch = 'reserved-no-production-upload';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function deploymentId(value) {
  assert.equal(typeof value, 'string');
  const normalized = value.toLowerCase();
  assert.match(normalized, uuid);
  assert.equal(normalized.length, 36);
  return normalized;
}

export function matchesFingerprint(deployment, expected) {
  try { return sha256(deploymentId(deployment?.id)) === expected; }
  catch { return false; }
}

export async function completeList(read, path, max) {
  const query = (page) => path + '?page=' + page + '&per_page=3';
  const first = await read(query(1));
  assert.ok(Array.isArray(first.result) && first.result.length <= max);
  assert.ok(first.result_info?.page === undefined || first.result_info.page === 1);
  if (first.result_info?.total_count !== undefined) {
    assert.equal(first.result_info.total_count, first.result.length);
    assert.ok((first.result_info.total_pages ?? 1) <= 1);
  } else {
    const next = await read(query(2));
    assert.ok(Array.isArray(next.result) && next.result.length === 0);
    assert.ok(next.result_info?.page === undefined || next.result_info.page === 2);
  }
  return first.result;
}

export function projectId(item) {
  assert.equal(item?.name, project);
  assert.equal(item.production_branch, reservedBranch);
  assert.equal(item.subdomain, project + '.pages.dev');
  assert.ok(typeof item.id === 'string' && item.id.length > 0 && !item.source);
  return item.id;
}

function exactPrevious(item, id, expected) {
  assert.equal(matchesFingerprint(item, expected), true);
  assert.equal(item.project_id, id);
  assert.equal(item.project_name, project);
  assert.equal(item.environment, 'preview');
  assert.equal(item.deployment_trigger?.type, 'ad_hoc');
  const metadata = item.deployment_trigger.metadata;
  assert.equal(metadata?.branch, 'check-' + previousIntent);
  assert.equal(metadata.commit_message, 'pages-intent:' + previousIntent);
  assert.equal(metadata.commit_hash, chain.prep.record.sha);
  assert.equal(item.latest_stage?.name, 'deploy');
  assert.equal(item.latest_stage.status, 'success');
}

export async function checkPrevious(read, listed, id, expected) {
  exactPrevious(listed, id, expected);
  const normalized = deploymentId(listed.id);
  const { result: detail } = await read(projectPath + '/deployments/' + normalized);
  exactPrevious(detail, id, expected);
  assert.equal(deploymentId(detail.id), normalized);
}

export async function probePrevious(read) {
  const [listed] = await completeList(read, '/pages/projects', 1);
  const id = projectId(listed);
  assert.equal(projectId((await read(projectPath)).result), id);
  const [prior] = await completeList(read, projectPath + '/deployments', 1);
  const { correctedDigest, oldDigest } = chain.correction.record;
  await checkPrevious(read, prior, id, correctedDigest);
  let oldRejected = false;
  try { await checkPrevious(read, prior, id, oldDigest); }
  catch { oldRejected = true; }
  assert.equal(oldRejected, true);
  return { prior_list_and_detail_match: true, previous_wrong_fingerprint_rejected: true };
}
