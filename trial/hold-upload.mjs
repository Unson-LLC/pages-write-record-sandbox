import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleDigest, bundleUrl } from '../preview-fixture/pin-wrangler.mjs';
import { cloudTransport, holdClientReadback } from './hold-cloud.mjs';
import { settings, verifyBaseOutcome } from './hold-ledger.mjs';
import { sha256 } from './record.mjs';

function runQuiet(command, args, options = {}) {
  const output = spawnSync(command, args, { ...options, stdio: 'ignore' });
  assert.equal(output.status, 0);
  assert.equal(output.error, undefined);
}

let directory;
try {
  await verifyBaseOutcome();
  const io = cloudTransport(process.env);
  const credential = (await io.verify()).result;
  assert.equal(credential?.status, 'active');
  assert.ok(Date.parse(credential.expires_on) - Date.now() > 5 * 60 * 1000);
  assert.ok(!credential.not_before || Date.parse(credential.not_before) <= Date.now());
  const packageDir = new URL('../preview-fixture/node_modules/wrangler/', import.meta.url);
  const version = JSON.parse(readFileSync(new URL('package.json', packageDir)));
  const archive = fileURLToPath(new URL('../preview-fixture/site.tar', import.meta.url));
  assert.equal(version.version, '4.37.1');
  assert.equal(bundleDigest(readFileSync(bundleUrl)), '2746a7b48549a693f8a62c86234c42704785212c2ab3e3b1f54268d7d0b74851');
  assert.equal(sha256(readFileSync(archive)), settings.record.artifactDigest);
  directory = mkdtempSync(join(process.env.RUNNER_TEMP, 'sandbox-hold-'));
  runQuiet('tar', ['-xf', archive, '-C', directory, '--', 'index.html'], { timeout: 10_000 });
  assert.equal(sha256(readFileSync(join(directory, 'index.html'))), settings.indexDigest);
  const result = await holdClientReadback({ ...io, deploy({ project, branch, marker, sha }) {
    const executable = fileURLToPath(new URL('bin/wrangler.js', packageDir));
    runQuiet(process.execPath, [executable, 'pages', 'deploy', directory,
      '--project-name', project, '--branch', branch, '--commit-hash', sha,
      '--commit-message', marker, '--commit-dirty=true'], {
      cwd: directory, timeout: 165_000, killSignal: 'SIGKILL',
      env: { PATH: process.env.PATH, HOME: directory, CI: 'true', NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false',
        CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN },
    });
  } });
  console.log(JSON.stringify(result));
  process.exitCode = result.clientReadbackHeld ? 0 : 1;
} catch {
  console.log(JSON.stringify({ terminalState: 'blocked', clientReadbackHeld: false, observedAt: new Date().toISOString() }));
  process.exitCode = 1;
} finally {
  if (directory) {
    try { rmSync(directory, { recursive: true, force: true }); } catch { /* Keep private details inside the runner. */ }
  }
}
