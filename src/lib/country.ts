/**
 * A two-letter country code as a reader sees it: a flag and an English name.
 * Unknown or malformed codes give null, so the caller shows nothing.
 */
let names: Intl.DisplayNames | null = null;

export function countryLabel(code: string | null | undefined): { flag: string; name: string } | null {
  if (!code || !/^[A-Z]{2}$/.test(code)) return null;
  let name = code;
  try {
    names ??= new Intl.DisplayNames(['en-GB'], { type: 'region' });
    name = names.of(code) ?? code;
  } catch { /* an engine without region names still shows the code */ }
  if (name === code) return null;
  const flag = String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
  return { flag, name };
}
