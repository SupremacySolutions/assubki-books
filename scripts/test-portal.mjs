/*
 * Pure helpers behind the owner's portal: status colours, warning rules,
 * notification timing, traffic sources and the rest. None of them touch
 * Cloudflare, so plain Node can check them.
 *
 *   npm run test:portal
 */
import { runQueued, done } from './portal-tests/harness.mjs';

const SUITES = ['attention', 'warnings', 'needs', 'traffic-source', 'script-split'];

for (const name of SUITES) {
  console.log(`\n${name}`);
  await import(`./portal-tests/${name}.mjs`);
  await runQueued();
}
done();
