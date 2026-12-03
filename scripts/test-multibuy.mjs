/*
 * Multi-buy pricing, checked by arithmetic anyone can do on paper.
 *
 * src/lib/multibuy.ts is what the book page, the basket, checkout and the
 * order all charge with, so a mistake in it is a mistake in every figure the
 * shop shows. These cases are the ones the owner described, plus the edges
 * that would cost a customer money if they went wrong.
 *
 *   node --experimental-strip-types --no-warnings scripts/test-multibuy.mjs
 */
import assert from 'node:assert/strict';
import {
  lineCost,
  multibuySaving,
  marginalSaving,
  lineTotal,
  parseOffers,
  validateOffers,
  groupSavings,
  offersForLine,
  additionSavings,
  spreadSavings,
} from '../src/lib/multibuy.ts';

let passed = 0;
function test(name, run) {
  run();
  passed++;
  console.log(`  ok  ${name}`);
}

// £3.00 each; 10 or more at £2.50 each; exactly 20 for £45.
const offers = [
  { kind: 'from', qty: 10, pence: 250 },
  { kind: 'bundle', qty: 20, pence: 4500 },
];

test('one copy is the ordinary price', () => {
  assert.equal(lineCost(1, 300, offers), 300);
  assert.equal(multibuySaving(1, 300, offers), 0);
});

test('below every threshold nothing changes', () => {
  assert.equal(lineCost(9, 300, offers), 2700);
});

test('"10 or more" prices every copy at the rate', () => {
  assert.equal(lineCost(10, 300, offers), 2500);
  assert.equal(lineCost(15, 300, offers), 3750);
});

test('an exact bundle is the bundle price', () => {
  assert.equal(lineCost(20, 300, offers), 4500);
  assert.equal(multibuySaving(20, 300, offers), 1500);
});

test('25 is one bundle plus five at the 10+ rate', () => {
  assert.equal(lineCost(25, 300, offers), 4500 + 5 * 250);
});

test('bundles repeat', () => {
  assert.equal(lineCost(40, 300, offers), 9000);
});

test('the cheapest combination wins, never a dearer one', () => {
  // 19 copies: too few for the bundle, so every copy is at the 10+ rate.
  assert.equal(lineCost(19, 300, offers), 19 * 250);
  // A bundle worse than the rate is never chosen.
  const worse = [{ kind: 'from', qty: 2, pence: 200 }, { kind: 'bundle', qty: 5, pence: 1400 }];
  assert.equal(lineCost(5, 300, worse), 1000);
});

test('"3 for £10" stays exact to the penny', () => {
  const three = [{ kind: 'bundle', qty: 3, pence: 1000 }];
  assert.equal(lineCost(3, 400, three), 1000);
  assert.equal(lineCost(4, 400, three), 1400);
  assert.equal(lineTotal({ pricePence: 400, qty: 4, multibuyPence: multibuySaving(4, 400, three) }), 1400);
});

test('a sale cheaper than the offer wins, and they never stack', () => {
  // A 20% sale takes £3.00 to £2.40 - already under the £2.50 rate.
  assert.equal(lineCost(10, 240, offers), 2400);
  assert.equal(multibuySaving(10, 240, offers), 0);
  // The bundle at £2.25 each still beats the sale price.
  assert.equal(lineCost(20, 240, offers), 4500);
});

test('copies added to an order earn the saving their arrival makes', () => {
  // Eight on the order, three more: eleven crosses "10 or more".
  const extra = marginalSaving(8, 3, 300, offers);
  assert.equal(extra, 300 * 3 - (lineCost(11, 300, offers) - lineCost(8, 300, offers)));
  assert.ok(extra > 0);
  // Never negative, whatever the quantities.
  for (let held = 0; held < 30; held++) {
    for (let add = 1; add < 30; add++) assert.ok(marginalSaving(held, add, 300, offers) >= 0);
  }
});

test('the saving never exceeds the full price', () => {
  for (let q = 0; q < 60; q++) assert.ok(lineCost(q, 300, offers) <= q * 300);
});

test('stored offers are read forgivingly', () => {
  assert.deepEqual(parseOffers(null), []);
  assert.deepEqual(parseOffers('not json'), []);
  assert.deepEqual(parseOffers('[{"kind":"from","qty":1,"pence":100}]'), []);
  assert.deepEqual(parseOffers(JSON.stringify(offers)), offers);
});

test('offers that are not a discount are refused', () => {
  assert.equal(validateOffers(offers, 300), null);
  assert.match(validateOffers([{ kind: 'from', qty: 10, pence: 300 }], 300), /not less/);
  assert.match(validateOffers([{ kind: 'bundle', qty: 20, pence: 6000 }], 300), /not less/);
  assert.match(validateOffers([{ kind: 'bundle', qty: 1, pence: 100 }], 300), /from 2/);
  assert.match(
    validateOffers([{ kind: 'from', qty: 10, pence: 250 }, { kind: 'from', qty: 10, pence: 240 }], 300),
    /two offers/,
  );
});


/*
 * Choices of one listing count together: the 13-line Mushaf at £13, "10 for
 * £120", bought as six brown and four green.
 */
const mushaf = [{ kind: 'bundle', qty: 10, pence: 12000 }];

test('colours of one listing are priced as one quantity', () => {
  const s = groupSavings([
    { key: 'brown', qty: 6, unitPence: 1300, offers: mushaf, group: 1 },
    { key: 'green', qty: 4, unitPence: 1300, offers: mushaf, group: 1 },
  ]);
  assert.equal(s.get('brown') + s.get('green'), 1000);
  assert.equal(s.get('brown'), 600);
  assert.equal(s.get('green'), 400);
});

test('the shares always add up to the whole saving, to the penny', () => {
  const offersOdd = [{ kind: 'bundle', qty: 3, pence: 1000 }];
  for (let a = 1; a < 8; a++) {
    for (let b = 1; b < 8; b++) {
      const s = groupSavings([
        { key: 'a', qty: a, unitPence: 399, offers: offersOdd, group: 7 },
        { key: 'b', qty: b, unitPence: 399, offers: offersOdd, group: 7 },
      ]);
      assert.equal(s.get('a') + s.get('b'), multibuySaving(a + b, 399, offersOdd));
      assert.ok(s.get('a') >= 0 && s.get('b') >= 0);
    }
  }
});

test('an ordinary book is priced on its own, as before', () => {
  const s = groupSavings([
    { key: 'x', qty: 25, unitPence: 300, offers, group: null },
    { key: 'y', qty: 4, unitPence: 300, offers, group: null },
  ]);
  assert.equal(s.get('x'), multibuySaving(25, 300, offers));
  assert.equal(s.get('y'), 0);
});

test('different listings never count together', () => {
  const s = groupSavings([
    { key: 'a', qty: 5, unitPence: 1300, offers: mushaf, group: 1 },
    { key: 'b', qty: 5, unitPence: 1300, offers: mushaf, group: 2 },
  ]);
  assert.equal(s.get('a') + s.get('b'), 0);
});

test("a choice takes its listing's offers only at the listing's price", () => {
  const listing = { listing_multibuy: JSON.stringify(mushaf), listing_price_pence: 1300, choice_of: 1, multibuy: null };
  assert.deepEqual(offersForLine({ ...listing, price_pence: 1300 }), { offers: mushaf, group: 1 });
  assert.deepEqual(offersForLine({ ...listing, price_pence: 1500 }), { offers: [], group: null });
  assert.deepEqual(
    offersForLine({ multibuy: JSON.stringify(offers), price_pence: 300 }),
    { offers, group: null },
  );
});


// Adding to an order that already exists (the portal's Add books).
{
  const mushaf = [{ kind: 'bundle', qty: 20, pence: 13000 }];
  const g = 'g823:700';
  test('ten more across four colours completes "20 for £130" on an order of ten (ASB-BLTR)', () => {
    const held = [{ group: g, qty: 2 }, { group: g, qty: 2 }, { group: g, qty: 3 }, { group: g, qty: 3 }];
    const add = [3, 3, 2, 2].map((qty) => ({ group: g, qty, unitPence: 700, offers: mushaf }));
    const s = additionSavings(held, add);
    assert.equal(s.reduce((a, b) => a + b, 0), 1000);
    assert.deepEqual(s, [0, 0, 0, 1000]);
  });
  test('colours added alone to an order of other books earn nothing they did not reach', () => {
    const s = additionSavings([{ group: 'b5:900', qty: 30 }], [{ group: g, qty: 5, unitPence: 700, offers: mushaf }]);
    assert.deepEqual(s, [0]);
  });
  test('a plain book is a group of its own, as before', () => {
    const offers = [{ kind: 'from', qty: 10, pence: 250 }];
    // 8 held at £3, add 4: the new 4 at £2.50 and the 8 keep their quote.
    const s = additionSavings([{ group: 'b1:300', qty: 8 }], [{ group: 'b1:300', qty: 4, unitPence: 300, offers }]);
    assert.equal(s[0], 600);
    assert.equal(s[0], lineCost(8, 300, offers) + 4 * 300 - lineCost(12, 300, offers));
  });
  test('one copy completing a bundle never makes its line negative once spread', () => {
    const [saving] = additionSavings([{ group: g, qty: 19 }], [{ group: g, qty: 1, unitPence: 700, offers: mushaf }]);
    assert.equal(saving, 1000);
    const spread = spreadSavings([
      { key: 'a', qty: 7, unitPence: 700, saving: 0 },
      { key: 'b', qty: 6, unitPence: 700, saving: 0 },
      { key: 'c', qty: 6, unitPence: 700, saving: 0 },
      { key: 'new', qty: 1, unitPence: 700, saving },
    ]);
    assert.deepEqual([...spread.values()], [350, 300, 300, 50]);
  });
  test('a spread share is never more than the line costs', () => {
    const spread = spreadSavings([{ key: 'a', qty: 1, unitPence: 100, saving: 0 }, { key: 'b', qty: 1, unitPence: 100, saving: 500 }]);
    assert.ok([...spread.values()].every((v) => v <= 100));
  });
  test('the same colour at a different price is not pooled', () => {
    const s = additionSavings([{ group: 'g823:700', qty: 18 }], [{ group: 'g823:630', qty: 2, unitPence: 630, offers: mushaf }]);
    assert.deepEqual(s, [0]);
  });
}

console.log(`\n${passed} multi-buy checks passed`);
