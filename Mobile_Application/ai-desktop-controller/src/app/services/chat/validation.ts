/**
 * Phone-side checks for paths, names and numbers in chat commands.
 *
 * These run before anything is sent to the laptop. They are a first line of
 * defence only: the Desktop Agent validates every path again (allowed roots,
 * symlinks, protected and sensitive files) and stays the authority.
 */

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const WINDOWS_PATH = /^[A-Za-z]:\\[^<>"|?*]*$/;
const FILE_NAME = /^[^\\/:*?"<>|]{1,255}$/;
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Uses backslashes and removes a trailing backslash (except after the drive). */
export function normalizeWindowsPath(path: string): string {
  let value = path.trim().replace(/\//g, '\\').replace(/\\{2,}/g, '\\');
  if (value.length > 3 && value.endsWith('\\')) {
    value = value.slice(0, -1);
  }
  return value;
}

/** Returns an error message, or null when the path looks like a valid absolute Windows path. */
export function checkWindowsPath(path: unknown): string | null {
  if (typeof path !== 'string' || !path.trim()) {
    return 'The path is empty.';
  }
  const value = normalizeWindowsPath(path);
  if (value.length > 260) {
    return 'The path is too long.';
  }
  if (CONTROL_CHARS.test(value)) {
    return 'The path contains invalid characters.';
  }
  if (!WINDOWS_PATH.test(value)) {
    return `"${value}" is not a full Windows path (like C:\\Users\\you\\Documents).`;
  }
  if (value.split('\\').some(part => part === '..' || part === '.')) {
    return 'Paths with "." or ".." are not allowed.';
  }
  return null;
}

/** Returns an error message, or null when the name is a valid file or folder name. */
export function checkItemName(name: unknown): string | null {
  if (typeof name !== 'string' || !name.trim()) {
    return 'The name is empty.';
  }
  const value = name.trim();
  if (CONTROL_CHARS.test(value) || !FILE_NAME.test(value)) {
    return `"${value}" is not a valid name. Names cannot contain \\ / : * ? " < > |.`;
  }
  if (value === '.' || value === '..' || /[. ]$/.test(value) || RESERVED_NAMES.test(value)) {
    return `"${value}" is not allowed as a file or folder name.`;
  }
  return null;
}

/** The folder that contains a path, or null for a drive root. */
export function parentPath(path: string): string | null {
  const value = normalizeWindowsPath(path);
  const index = value.lastIndexOf('\\');
  if (index <= 2) {
    return value.length > 3 ? value.slice(0, 3) : null;
  }
  return value.slice(0, index);
}

/** The last part of a path ("report.pdf" for "C:\\Docs\\report.pdf"). */
export function baseName(path: string): string {
  const value = normalizeWindowsPath(path);
  return value.slice(value.lastIndexOf('\\') + 1) || value;
}

const ORDINAL_WORDS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10
};

/**
 * Reads a choice number from text such as "2", "#2", "number 2", "option 2",
 * "the second one", "2nd". Returns null if the text is not just a choice.
 */
export function parseChoiceNumber(text: string): number | null {
  const value = text.trim().toLowerCase().replace(/[.!?]+$/, '');
  const match = value.match(
    /^(?:(?:pick|choose|select|open|use|take)\s+)?(?:the\s+)?(?:number\s+|no\.?\s*|option\s+|item\s+|#)?(\d{1,2}(?:st|nd|rd|th)?|[a-z]+)(?:\s+(?:one|option|item|file|folder))?$/
  );
  if (!match) {
    return null;
  }
  const token = match[1].replace(/^(\d+)(?:st|nd|rd|th)$/, '$1');
  const number = /^\d+$/.test(token) ? Number(token) : ORDINAL_WORDS[token];
  return number && number >= 1 && number <= 99 ? number : null;
}

/** Reads an item number from phrases like "the second one", "number 3", "item 2", "2nd file". */
export function parseItemNumber(text: string): number | null {
  const value = text.trim().toLowerCase();
  const numbered = value.match(/^(?:the\s+)?(?:number|no\.?|item|option|#)\s*(\d{1,2})$/);
  if (numbered) {
    return Number(numbered[1]) || null;
  }
  const ordinal = value.match(/^(?:the\s+)?(\d{1,2}(?:st|nd|rd|th)|[a-z]+)\s+(?:one|item|file|folder|entry)$/);
  if (ordinal) {
    const token = ordinal[1].replace(/(st|nd|rd|th)$/, '');
    const number = /^\d+$/.test(token) ? Number(token) : ORDINAL_WORDS[ordinal[1]];
    return number && number >= 1 ? number : null;
  }
  return null;
}
