import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { diagnose } from './preflight.mjs';

const project = 'record-preview-37a9c27bc39d49088516ae7aae44f9d9';
const projectPath = '/pages/projects/' + project;
const fixtureSha = '5541541a27b3d68bdb28f4f5ed793184a4bfb55a';
const archive = readFileSync(new URL('./site.tar', import.meta.url));
const now = Date.parse('2026-12-07T22:30:00Z');

function fixture({ listedId = 'test-project', detailId = 'test-project', expires = '2026-12-07T23:00:00Z',
  previousStatus = 'success', denied = false, missingCount = false, secondPage = [] } = {}) {
  const priorId = '37a9c27b-c39d-4908-8516-ae7aae44f9d9';
  const listed = { id: listedId, name: project, subdomain: project + '.pages.dev',
    production_branch: 'reserved-no-production-upload' };
  return {
    github: () => { throw new Error('not exercised in provider fixtures'); },
    archive,
    now,
    cloudflare(path, scoped = true) {
      if (path === '/user/tokens/verify') {
        assert.equal(scoped, false);
        if (denied) throw new Error('sensitive provider detail');
        return { result: { status: 'active', expires_on: expires } };
      }
      if (path === '/pages/projects?page=1&per_page=3') return { result: [listed], result_info: { total_count: 1 } };
      if (path === projectPath) return { result: { ...listed, id: detailId } };
      if (path === projectPath + '/deployments?page=1&per_page=3') {
        const result = [{
          id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          project_name: project, project_id: 'test-project', environment: 'preview',
          deployment_trigger: { type: 'ad_hoc', metadata: {
            branch: 'check-' + priorId, commit_hash: fixtureSha, commit_message: 'pages-intent:' + priorId,
          } },
          latest_stage: { name: 'deploy', status: previousStatus },
        }];
        return missingCount ? { result } : { result, result_info: { total_count: 1 } };
      }
      assert.equal(path, projectPath + '/deployments?page=2&per_page=3');
      return { result: secondPage };
    },
  };
}

test('separates project ID disagreement from the other project checks', async () => {
  const result = await diagnose(fixture({ detailId: 'different-test-project' }));
  assert.equal(result.listed_project_id_present, true);
  assert.equal(result.detail_project_id_present, true);
  assert.equal(result.project_id_consistent, false);
  assert.equal(result.previous_deployment_project_id, true);
});

test('distinguishes expiry at the original run from expiry at diagnostic time', async () => {
  const result = await diagnose(fixture({ expires: '2026-12-07T22:32:00Z' }));
  assert.equal(result.token_ttl_at_original_preflight, true);
  assert.equal(result.token_ttl_at_diagnostic, false);
});

test('provider denial produces booleans and omits private failure details', async () => {
  const result = await diagnose(fixture({ denied: true }));
  assert.equal(result.token_verify_get, false);
  assert.equal(result.token_active, false);
  assert.equal(result.projects_get, true);
  assert.ok(Object.values(result).every((item) => typeof item === 'boolean'));
});

test('discovers an extra deployment when the count is unavailable', async () => {
  const result = await diagnose(fixture({ missingCount: true, secondPage: [{}] }));
  assert.equal(result.deployments_one_item, true);
  assert.equal(result.deployments_page_2_get, true);
  assert.equal(result.deployments_complete, false);
});

test('distinguishes an unconfirmed deployment from previous commit identity', async () => {
  const result = await diagnose(fixture({ previousStatus: 'active' }));
  assert.equal(result.previous_deployment_sha, true);
  assert.equal(result.previous_deployment_project_id, true);
  assert.equal(result.previous_deployment_terminal, false);
  assert.equal(result.previous_deployment_fingerprint, false);
});
