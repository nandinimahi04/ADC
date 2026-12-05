/** Small text helpers shared by the domain rule modules. */

const LEADING_FILLERS =
  /^(?:(?:ok|okay|now|then|and|also|so|hey|jarvis|please|pls|plz|kindly|just|can you|could you|would you|will you|i want to|i want you to|i need to|lets|let's)\s+)+/i;
const TRAILING_FILLERS = /(?:\s+(?:please|pls|plz|now|for me|thanks|thank you))+$/i;

/**
 * Keeps the user's casing (file names matter) but removes polite fillers,
 * surrounding quotes and end punctuation: "Now, please open it!" -> "open it".
 */
export function tidy(raw: string): string {
  return raw
    .trim()
    .replace(/^[,;:\s]+/, '')
    .replace(/[!?]+$/, '')
    .replace(/\.$/, '')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(LEADING_FILLERS, '')
    .replace(TRAILING_FILLERS, '')
    .trim();
}

/** Lower-case version of tidy() for matching phrases. */
export function phrase(raw: string): string {
  return tidy(raw).toLowerCase().replace(/[’']/g, '');
}

export function stripQuotes(value: string): string {
  return value.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
}

/** Damerau-Levenshtein distance, for typo-tolerant single words. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => {
    const row = new Array<number>(b.length + 1).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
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

/** True if `word` is `target` or a likely typo of it (words of 5+ letters only). */
export function isTypoOf(word: string, target: string): boolean {
  if (word === target) return true;
  if (word.length < 5 || target.length < 5) return false;
  return editDistance(word, target) <= (target.length <= 7 ? 1 : 2);
}

/** Replaces likely typos of the given keywords (each word checked separately). */
export function fixTypos(text: string, keywords: readonly string[]): string {
  return text
    .split(' ')
    .map(word => keywords.find(k => isTypoOf(word, k)) ?? word)
    .join(' ');
}
