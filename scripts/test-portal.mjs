/*
 * Pure helpers behind the owner's portal: status colours, warning rules,
 * notification timing, traffic sources and the rest. None of them touch
 * Cloudflare, so plain Node can check them.
 *
 * Every file in scripts/portal-tests/ except the harness is a suite, so a new
 * one is picked up by being added - nothing here needs to change.
 *
 *   npm run test:portal
 */
import { readdirSync } from 'node:fs';
import { runQueued, done } from './portal-tests/harness.mjs';

const SUITES = readdirSync(new URL('./portal-tests/', import.meta.url))
  .filter((f) => f.endsWith('.mjs') && f !== 'harness.mjs')
  .sort();

for (const file of SUITES) {
  console.log(`\n${file.replace(/\.mjs$/, '')}`);
  await import(`./portal-tests/${file}`);
  await runQueued();
}
done();
