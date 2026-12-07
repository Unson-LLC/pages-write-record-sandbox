import { cloudTransport, recoverByGet } from './hold-cloud.mjs';
import { verifyBaseOutcome } from './hold-ledger.mjs';

try {
  await verifyBaseOutcome();
  const record = await recoverByGet(cloudTransport(process.env));
  console.log(JSON.stringify(record));
  process.exitCode = record.terminalState === 'success' ? 0 : 1;
} catch {
  console.log(JSON.stringify({ terminalState: 'unconfirmed', observedAt: new Date().toISOString() }));
  process.exitCode = 1;
}
