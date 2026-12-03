/*
 * The smallest test harness that does the job, shared by the portal's pure
 * helpers. Same shape as the one at the top of scripts/test-multibuy.mjs.
 */
let passed = 0;
let failed = 0;
const queue = [];

export function test(name, run) {
  queue.push({ name, run });
}

export async function runQueued() {
  while (queue.length) {
    const { name, run } = queue.shift();
    try {
      await run();
      passed++;
      console.log(`  ok  ${name}`);
    } catch (err) {
      failed++;
      process.exitCode = 1;
      console.log(`  FAIL ${name}\n       ${err?.message ?? err}`);
    }
  }
}

export function done() {
  console.log(`\n${passed} passed${failed ? `, ${failed} failed` : ''}`);
}
