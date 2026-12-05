/**
 * File commands that name a file or a well-known folder instead of a
 * full path: "open report.pdf", "delete notes.txt", "list downloads",
 * "show my documents folder".
 *
 * Full paths ("open file C:\\Docs\\a.txt") are still parsed by the
 * original rules in chat-rules.ts. The names here are resolved against the
 * folder the user listed last (ContextResolver) or against the laptop's
 * allowed folders; nothing is guessed.
 */

import type { Intent, RefAction, RefDestination, RefTarget } from '../../chat-rules';
import { parseItemNumber } from '../validation';
import { stripQuotes, tidy } from './text';

/** Well-known folders, by the words people use for them. */
export const ROOT_WORDS: Record<string, string> = {
  download: 'Downloads', downloads: 'Downloads',
  document: 'Documents', documents: 'Documents', docs: 'Documents',
  desktop: 'Desktop',
  picture: 'Pictures', pictures: 'Pictures', photos: 'Pictures',
  music: 'Music', video: 'Videos', videos: 'Videos'
};
const ROOT_PATTERN = Object.keys(ROOT_WORDS).join('|');

const NAME_VERBS: Record<string, RefAction> = {
  open: 'open', close: 'close', delete: 'delete', remove: 'delete', erase: 'delete'
};

/** Looks like a web address, not a file ("google.com", "www.x.org"). */
const WEB_LIKE = /^(?:https?:\/\/|www\.)|\.(?:com|org|net|in|io|co|gov|edu|dev|app|ai|uk|us|info|me|tv)(?:\/.*)?$/i;
/** File-like name: has an extension of 1-8 letters/digits. */
const HAS_EXTENSION = /\.[A-Za-z0-9]{1,8}$/;
const PRONOUNS = /^(?:it|that|this|them|those|that one|this one|the file|that file|this file|the folder|that folder)$/i;

function isNameCandidate(name: string, explicitKind: boolean): boolean {
  if (!name || name.length > 255 || PRONOUNS.test(name)) return false;
  if (/[\\/:*?"<>|]/.test(name)) return false; // paths are handled elsewhere
  if (WEB_LIKE.test(name)) return false;
  return explicitKind || HAS_EXTENSION.test(name);
}

export function parseFileNameCommand(raw: string): Intent[] | null {
  const text = tidy(raw);
  const lower = text.toLowerCase();
  if (!text || /[a-z]:[\\/]/i.test(text)) return null;

  // Well-known folders. "desktop" needs "folder", "my" or a listing verb,
  // because "show desktop" is the Win+D shortcut.
  const root = lower.match(
    new RegExp(`^(?:(open|list|show|browse|view|go\\s+to|whats\\s+in|what\\s+is\\s+in|what's\\s+in|list\\s+files\\s+in|show\\s+files\\s+in|files\\s+in)\\s+)(my\\s+|the\\s+)?(${ROOT_PATTERN})(\\s+folder)?$`)
  );
  if (root) {
    const word = root[3];
    const verb = root[1];
    const explicit = Boolean(root[2] || root[4]) || /what|list|files|go\s+to/.test(verb);
    if (word !== 'desktop' || explicit) {
      return [{ type: 'ref', action: 'list', target: { kind: 'root', name: ROOT_WORDS[word] } }];
    }
    return null;
  }

  // rename <name> to <new name>
  const rename = text.match(/^rename\s+(?:the\s+)?(?:(file|folder|item)\s+)?(.+?)\s+(?:to|as)\s+(.+)$/i);
  if (rename) {
    const name = stripQuotes(rename[2]);
    if (isNameCandidate(name, Boolean(rename[1]))) {
      return [{ type: 'ref', action: 'rename', target: { kind: 'name', name }, newName: stripQuotes(rename[3]) }];
    }
    return null;
  }

  // open / close / delete <name>
  const named = text.match(/^(open|close|delete|remove|erase)\s+(?:the\s+)?(?:(file|folder|document|item)\s+)?(?:called\s+|named\s+)?(.+)$/i);
  if (named) {
    const name = stripQuotes(named[3]);
    if (isNameCandidate(name, Boolean(named[2]))) {
      const action = NAME_VERBS[named[1].toLowerCase()];
      return [{ type: 'ref', action, target: { kind: 'name', name } }];
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Copy, move and file search
// ---------------------------------------------------------------------------

const DRIVE_PATH = /^[a-z]:[\\/]/i;
const PRONOUN_SOURCE = /^(?:it|that|this|that\s+one|this\s+one)$/i;
const ROOT_DESTINATION = new RegExp(`^(?:my\\s+|the\\s+)?(${ROOT_PATTERN})(?:\\s+folder)?$`, 'i');

function pathOf(value: string): string {
  return stripQuotes(value).replace(/\//g, '\\');
}

/** "it", "that file", "number 2", "report.pdf", "file report", "C:\\x\\a.txt" */
function sourceTarget(rawSource: string): RefTarget | null {
  const source = stripQuotes(rawSource);
  const lower = source.toLowerCase();
  if (DRIVE_PATH.test(source)) return { kind: 'path', path: pathOf(source) };
  if (PRONOUN_SOURCE.test(lower)) return { kind: 'it' };
  if (/^(?:that|this|the)\s+file$/.test(lower)) return { kind: 'file' };
  if (/^(?:that|this|the)\s+(?:folder|directory)$/.test(lower)) return { kind: 'folder' };
  const index = /^\d{1,2}$/.test(lower) ? Number(lower) : parseItemNumber(lower);
  if (index !== null) return { kind: 'index', index };
  const named = source.match(/^(?:the\s+)?(?:(file|folder)\s+)?(?:called\s+|named\s+)?(.+)$/i);
  if (named) {
    const name = stripQuotes(named[2]);
    if (isNameCandidate(name, Boolean(named[1]))) return { kind: 'name', name };
  }
  return null;
}

function destinationOf(rawDestination: string): RefDestination | null {
  const destination = stripQuotes(rawDestination).replace(/\s+folder$/i, '').trim();
  if (DRIVE_PATH.test(destination)) return { kind: 'path', path: pathOf(destination) };
  const root = rawDestination.trim().match(ROOT_DESTINATION);
  if (root) return { kind: 'root', name: ROOT_WORDS[root[1].toLowerCase()] };
  return null;
}

/** File search scope: an allowed folder by name, a full path, or the folder in context. */
type SearchScope = { kind: 'all' } | { kind: 'path'; path: string } | { kind: 'root'; name: string } | { kind: 'here' };

function scopeOf(rawScope: string | undefined): SearchScope | null {
  if (!rawScope) return { kind: 'all' };
  const scope = rawScope.trim();
  if (/^(?:my\s+|the\s+)?(?:pc|laptop|computer|files|drives?)$/i.test(scope)) return { kind: 'all' };
  if (/^(?:it|there|here|that\s+folder|this\s+folder|the\s+folder)$/i.test(scope)) return { kind: 'here' };
  const destination = destinationOf(scope);
  if (!destination) return null;
  return destination.kind === 'path' ? { kind: 'path', path: destination.path } : { kind: 'root', name: destination.name };
}

function searchIntent(rawQuery: string, scope: SearchScope): Intent[] | null {
  const query = stripQuotes(rawQuery).trim();
  if (!query || query.length > 100) return null;
  switch (scope.kind) {
    case 'all': return [{ type: 'search_files', query }];
    case 'path': return [{ type: 'search_files', query, path: scope.path }];
    case 'root': return [{ type: 'ref', action: 'search', target: { kind: 'root', name: scope.name }, query }];
    case 'here': return [{ type: 'ref', action: 'search', target: { kind: 'folder' }, query }];
  }
}

const FILE_WORDS = /\b(?:files?|folders?|documents?|docs|pdfs?|photos?|pictures?|spreadsheets?)\b/i;
const SCOPE_SUFFIX = /^(.+?)\s+(?:in|inside|under|on|from)\s+((?:my\s+|the\s+)?(?:pc|laptop|computer|files|drives?|it|there|here|that\s+folder|this\s+folder|the\s+folder)|[a-z]:[\\/].*|(?:my\s+|the\s+)?(?:\w+)(?:\s+folder)?)$/i;

export function parseFileTransferCommand(raw: string): Intent[] | null {
  const text = tidy(raw);
  if (!text) return null;

  // ---- copy / move <source> to <destination> ----------------------------------
  const transfer = text.match(/^(copy|move)\s+(.+?)\s+(?:to|into|over\s+to)\s+(.+)$/i);
  if (transfer) {
    const action = transfer[1].toLowerCase() as 'copy' | 'move';
    const source = sourceTarget(transfer[2]);
    const destination = destinationOf(transfer[3]);
    if (!source || !destination) return null;
    if (source.kind === 'path' && destination.kind === 'path') {
      return [{ type: action === 'copy' ? 'copy_item' : 'move_item', path: source.path, destination: destination.path }];
    }
    return [{ type: 'ref', action, target: source, destination }];
  }

  // ---- file search ---------------------------------------------------------------
  // "find report.pdf", "find files named budget in downloads", "where is invoice.xlsx",
  // "search my documents for tax", "search for report.pdf". Plain "search for X" is a web search.
  const inFolder = text.match(/^(?:search|look)\s+(?:in\s+|through\s+)?(?:my\s+|the\s+)?(files|documents|downloads|desktop|pictures|music|videos|pc|laptop|computer|it|that\s+folder|this\s+folder)\s+for\s+(.+)$/i);
  if (inFolder) {
    return searchIntent(inFolder[2], scopeOf(inFolder[1]) ?? { kind: 'all' });
  }

  const finder = text.match(/^(?:find|locate|where\s+is|where's|wheres|search\s+for|look\s+for|search)\s+(?:my\s+|the\s+|a\s+)?(?:(files?|folders?|documents?)\s+)?(?:named\s+|called\s+|containing\s+|with\s+)?(.+)$/i);
  if (!finder) return null;

  let query = finder[2].trim();
  let scope: SearchScope | null = { kind: 'all' };
  const scoped = query.match(SCOPE_SUFFIX);
  if (scoped) {
    const parsed = scopeOf(scoped[2]);
    if (parsed) {
      query = scoped[1];
      scope = parsed;
    }
  }
  query = query.replace(/\s+(?:files?|folders?)$/i, '').trim();

  const verb = text.split(/\s+/)[0].toLowerCase();
  const fileHint =
    Boolean(finder[1]) ||
    HAS_EXTENSION.test(stripQuotes(query)) && !WEB_LIKE.test(stripQuotes(query)) ||
    (scoped !== null && scope !== null && scope.kind !== 'all') ||
    /\s(?:on|in)\s+(?:my\s+|the\s+)?(?:pc|laptop|computer)$/i.test(text) ||
    FILE_WORDS.test(finder[2]) && /\b(?:my|the)\b/i.test(text);

  // "find"/"locate"/"where is" lean to files for a single name; "search" needs a clear hint.
  const singleName = !/\s/.test(stripQuotes(query)) || /^["'].+["']$/.test(query);
  if (fileHint || ((verb === 'find' || verb === 'locate' || verb === 'where' || verb === "where's" || verb === 'wheres') && singleName)) {
    return searchIntent(query, scope ?? { kind: 'all' });
  }
  return null;
}
