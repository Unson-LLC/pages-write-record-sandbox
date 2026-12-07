import { strict as assert } from 'node:assert';
import { probePrevious } from './cloud-evidence.mjs';

try {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
  assert.match(account ?? '', /^[0-9a-f]{32}$/u);
  assert.match(token ?? '', /^[A-Za-z0-9_-]{20,256}$/u);
  async function read(path) {
    const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + account + path, {
      method: 'GET', headers: { Authorization: 'Bearer ' + token },
      redirect: 'error', signal: AbortSignal.timeout(8_000),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.success, true);
    return body;
  }
  const checks = await probePrevious(read);
  for (const [name, value] of Object.entries(checks)) console.log(name + ' ' + value);
} catch {
  console.log('fingerprint_probe false');
  process.exitCode = 1;
}
