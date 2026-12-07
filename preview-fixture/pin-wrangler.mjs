import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const bundleUrl = new URL('./node_modules/wrangler/wrangler-dist/cli.js', import.meta.url);
const UPSTREAM = '34b9d11b9e197830e4a08aa5297e947ff0a1698d74daf901495f123a4804464a';
export const bundleDigest = (text) => createHash('sha256').update(text).digest('hex');

export const singlePost = [
  '  const deploymentResponse = await fetchResult(',
  '    COMPLIANCE_REGION_CONFIG_PUBLIC,',
  '    "/accounts/" + accountId + "/pages/projects/" + projectName + "/deployments",',
  '    { method: "POST", body: formData, redirect: "error" }',
  '  );',
  '  return { deploymentResponse, formData };',
].join('\n') + '\n';

export function pinSingleDeploymentPost(upstream) {
  if (bundleDigest(upstream) !== UPSTREAM) throw new Error('Unexpected Wrangler bundle');
  const first = upstream.indexOf('  let attempts = 0;\n  let lastErr;\n  while (attempts < MAX_DEPLOYMENT_ATTEMPTS) {');
  const endMarker = '  throw lastErr;\n';
  const end = upstream.indexOf(endMarker, first);
  if (first < 0 || end < first) throw new Error('Unexpected Wrangler deployment block');
  return upstream.slice(0, first) + singlePost + upstream.slice(end + endMarker.length);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const pinned = pinSingleDeploymentPost(readFileSync(bundleUrl, 'utf8'));
    writeFileSync(bundleUrl, pinned);
  } catch {
    process.exitCode = 1;
  }
}
