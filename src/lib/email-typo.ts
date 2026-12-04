/**
 * "Did you mean hotmail.com?"
 *
 * On 4 December 2026 a customer typed "hormail.com". The address was valid
 * in form, Resend took every email to it, and not one arrived. Checkout now
 * offers the likely address when the domain is a near miss of one of the
 * providers customers actually use. It only ever suggests: some people do
 * have unusual addresses, and the customer decides.
 */

const PROVIDERS = [
  'gmail.com',
  'hotmail.com',
  'hotmail.co.uk',
  'outlook.com',
  'live.co.uk',
  'yahoo.com',
  'yahoo.co.uk',
  'icloud.com',
  'aol.com',
  'btinternet.com',
  'googlemail.com',
  'live.com',
  'msn.com',
  'me.com',
];

/* Real providers near the ones above, which must never be "corrected":
   mail.com is one letter from gmail.com. */
const ALSO_REAL = [
  'mail.com', 'gmx.com', 'gmx.co.uk', 'ymail.com', 'rocketmail.com', 'proton.me', 'protonmail.com',
  'pm.me', 'sky.com', 'talktalk.net', 'virginmedia.com', 'ntlworld.com', 'blueyonder.co.uk',
  'outlook.co.uk', 'hotmail.fr', 'yahoo.fr', 'aol.co.uk', 'live.com.pk', 'hotmail.de', 'mac.com',
];

/** Damerau-Levenshtein distance (with adjacent swaps), small strings only. */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/*
 * Endings that are a slip for .com or .co.uk rather than a real country's:
 * yahoo.co.in or hotmail.ca are somebody's real address and must be left be.
 */
const SLIPPED_ENDINGS = new Set([
  'con', 'cmo', 'cm', 'co', 'om', 'comm', 'vom', 'xom', 'c0m', 'coom', 'cpm', 'cim',
  'co.ul', 'co.um', 'co.ku', 'co.k', 'couk', 'co.uk.', 'co.ukk', 'co.yk', 'co.jk', 'co.uj', 'cok.uk',
]);

const split = (domain: string) => {
  const dot = domain.indexOf('.');
  return dot < 0 ? { name: domain, ending: '' } : { name: domain.slice(0, dot), ending: domain.slice(dot + 1) };
};

/**
 * The corrected address, or null when the domain looks right or is not a
 * near miss of a known one.
 *
 * Either the name is a slip with the ending exactly right ("hormail.com",
 * "gmial.com", "yahooo.co.uk"), or the name is right and the ending is a
 * known slip ("gmail.con", "hotmail.co.ul"). Never both, and never a change
 * of country: that is how a real address gets "corrected" into a stranger's.
 */
export function suggestEmail(value: string): string | null {
  const email = value.trim();
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();
  if (PROVIDERS.includes(domain) || ALSO_REAL.includes(domain)) return null;
  const typed = split(domain);

  let best: string | null = null;
  let bestDistance = Infinity;
  for (const provider of PROVIDERS) {
    const known = split(provider);
    let gap = Infinity;
    if (typed.ending === known.ending && typed.name !== known.name) {
      const nameGap = distance(typed.name, known.name);
      if (nameGap <= (known.name.length <= 5 ? 1 : 2)) gap = nameGap;
    } else if (typed.name === known.name && SLIPPED_ENDINGS.has(typed.ending)) {
      const endingGap = distance(typed.ending, known.ending);
      if (endingGap <= 2) gap = endingGap;
    }
    if (gap < bestDistance) {
      best = provider;
      bestDistance = gap;
    }
  }
  return best ? `${local}@${best}` : null;
}
