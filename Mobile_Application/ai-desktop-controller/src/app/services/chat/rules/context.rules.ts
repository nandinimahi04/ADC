/**
 * Follow-up references: "close it", "open that folder", "delete the
 * second one", "rename it to notes.txt", "go up".
 *
 * These only produce a `ref` intent. ContextResolver turns it into a
 * normal command, which then gets that command's own validation and
 * confirmation. Nothing here talks to the laptop.
 */

import type { Intent, RefAction, RefTarget } from '../../chat-rules';
import { parseItemNumber } from '../validation';
import { fixTypos, stripQuotes, tidy } from './text';

const VERBS: Record<string, RefAction> = {
  open: 'open', show: 'open', view: 'open', launch: 'open', start: 'open', run: 'open', play: 'open',
  close: 'close', quit: 'close', exit: 'close',
  delete: 'delete', remove: 'delete', erase: 'delete', trash: 'delete',
  list: 'list', browse: 'list'
};
const VERB_PATTERN = Object.keys(VERBS).join('|');
const PRONOUN = '(?:it|that|this|that\\s+one|this\\s+one|them|those)';

function ref(action: RefAction, target: RefTarget, extra: { newName?: string; name?: string } = {}): Intent[] {
  return [{ type: 'ref', action, target, ...extra }];
}

function bareNumber(text: string): number | null {
  return /^\d{1,2}$/.test(text) ? Number(text) : parseItemNumber(text);
}

export function parseContextCommand(raw: string): Intent[] | null {
  const text = tidy(raw);
  const lower = fixTypos(text.toLowerCase(), ['delete', 'remove', 'rename', 'close']);
  if (!lower || /[a-z]:[\\/]/i.test(lower)) return null;

  // parent folder
  if (/^(?:go\s+up(?:\s+one\s+level)?|up\s+one\s+level|(?:go\s+(?:back\s+)?to\s+|open\s+|show\s+)?(?:the\s+)?parent(?:\s+folder)?|go\s+back\s+a\s+folder)$/.test(lower)) {
    return ref('list', { kind: 'parent' });
  }

  // "what's in it / there / that folder"
  if (/^(?:whats|what\s+is|what's)\s+(?:in|inside)\s+(?:it|there|that|this|that\s+folder|this\s+folder|the\s+folder)$/.test(lower)) {
    return ref('list', { kind: 'it' });
  }

  // rename it / that / that file / number 2 to <name>
  const rename = text.match(/^rename\s+(.+?)\s+(?:to|as)\s+(.+)$/i);
  if (rename) {
    const what = rename[1].toLowerCase().trim();
    const newName = stripQuotes(rename[2]);
    if (new RegExp(`^${PRONOUN}$`).test(what)) return ref('rename', { kind: 'it' }, { newName });
    if (/^(?:that|this|the)\s+file$/.test(what)) return ref('rename', { kind: 'file' }, { newName });
    if (/^(?:that|this|the)\s+(?:folder|directory)$/.test(what)) return ref('rename', { kind: 'folder' }, { newName });
    const index = bareNumber(what);
    if (index !== null) return ref('rename', { kind: 'index', index }, { newName });
    return null;
  }

  // create folder <name> [in it / there / here / in that folder]
  const mkdir = text.match(/^(?:create|make|new)\s+(?:a\s+)?(?:new\s+)?(?:folder|directory|dir)\s+(?:called\s+|named\s+)?["']?([^"'\\/:*?<>|]+?)["']?(?:\s+(?:in\s+(?:it|there|here|that\s+folder|this\s+folder|the\s+folder)|there|here))?$/i);
  if (mkdir && !/\s(?:in|inside|at|under)\s/i.test(` ${mkdir[1]} `)) {
    return ref('create_folder', { kind: 'folder' }, { name: mkdir[1].trim() });
  }

  const verb = lower.match(new RegExp(`^(${VERB_PATTERN})\\s+(.+)$`));
  if (!verb) return null;
  const action = VERBS[verb[1]];
  const rest = verb[2].trim();

  if (new RegExp(`^${PRONOUN}$`).test(rest)) {
    // "show it" for a folder means list it; the resolver decides by subject kind.
    return ref(action, { kind: 'it' });
  }
  if (/^(?:that|this|the)\s+(?:folder|directory)$/.test(rest)) return ref(action, { kind: 'folder' });
  if (/^(?:that|this|the)\s+file$/.test(rest)) return ref(action, { kind: 'file' });

  const index = bareNumber(rest);
  if (index !== null) return ref(action, { kind: 'index', index });

  return null;
}
