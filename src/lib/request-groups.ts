export function stripRequestMarks(terms: string): string {
  return terms.normalize('NFC').replace(/[\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06ed]/gu, '');
}

/** Common spellings of one requested title, for both requests and listings. */
export function groupKey(terms: string): string {
  return stripRequestMarks(terms)
    .toLowerCase()
    .replace(/[أإآٱ]/gu, 'ا')
    .replace(/[ىیےئ]/gu, 'ي')
    .replace(/[ةۃہھ]/gu, 'ه')
    .replace(/ک/gu, 'ك')
    .replace(/ؤ/gu, 'و')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .replace(/\s+/gu, ' ');
}

export function groupRequests<T extends { terms: string; at: number }>(rows: T[]) {
  const groups = new Map<string, { key: string; terms: string; rows: T[]; firstAt: number }>();
  for (const row of rows) {
    const key = groupKey(row.terms);
    const group = groups.get(key);
    if (group) {
      group.rows.push(row);
      group.firstAt = Math.min(group.firstAt, row.at);
    } else {
      groups.set(key, { key, terms: row.terms, rows: [row], firstAt: row.at });
    }
  }
  return [...groups.values()];
}
