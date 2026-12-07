import { confirmBlockedAlternative } from './hold-ledger.mjs';

try {
  console.log('different_intent_denied_before_send ' + await confirmBlockedAlternative());
} catch {
  console.log('different_intent_denied_before_send false');
  process.exitCode = 1;
}
