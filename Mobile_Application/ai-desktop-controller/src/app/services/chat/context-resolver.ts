/**
 * context-resolver.ts
 * ---------------------------------------------------------------
 * Turns a follow-up (`ref` intent) into a normal command using the
 * conversation context, or asks which target was meant.
 *
 * Rules:
 * - The result is an ordinary Intent. The chat engine validates it and
 *   applies the same confirmation (and server challenge) as if the user
 *   had typed the full command, so a reference never skips a check.
 * - If nothing matches, or the target is unclear, nothing runs: the user
 *   gets a question with numbered choices or an explanation.
 * - Destructive actions are never resolved from an ambiguous "it".
 * - Names come only from what the laptop returned (listings, allowed
 *   folders); file names are compared as plain text, never interpreted.
 * ---------------------------------------------------------------
 */

import { APP_LABELS, Intent, RefAction, RefDestination, RefTarget } from '../chat-rules';
import { ConversationContext, ListedItem, Subject } from './conversation-context';
import { baseName, normalizeWindowsPath, parentPath } from './validation';

export const MAX_CHOICES = 9;

export interface Choice {
  label: string;
  intent: Intent;
}

export type Resolution =
  | { kind: 'intent'; intent: Intent }
  | { kind: 'choose'; question: string; choices: Choice[] }
  | { kind: 'error'; text: string };

/** A follow-up, plus the destination folder once it is known (copy and move). */
type RefIntent = Extract<Intent, { type: 'ref' }> & { destinationPath?: string };

const ACTION_WORDS: Record<RefAction, string> = {
  open: 'open', close: 'close', delete: 'delete', rename: 'rename', list: 'show', create_folder: 'create a folder in',
  copy: 'copy', move: 'move', search: 'search'
};

function error(text: string): Resolution {
  return { kind: 'error', text };
}

function describeSubject(subject: Subject): string {
  if (subject.kind === 'app') return APP_LABELS[subject.app];
  return subject.path;
}

/** The command an action means for one target, or an explanation why it does not apply. */
function intentFor(action: RefAction, subject: Subject, ref: RefIntent): Intent | string {
  switch (subject.kind) {
    case 'app':
      if (action === 'open') return { type: 'open_app', app: subject.app };
      if (action === 'close') return { type: 'close_app', app: subject.app };
      return `I can only open or close ${APP_LABELS[subject.app]}, not ${ACTION_WORDS[action]} it.`;
    case 'file':
      if (action === 'open') return { type: 'open_file', path: subject.path };
      if (action === 'close') return { type: 'close_file', path: subject.path };
      if (action === 'delete') return { type: 'delete_item', path: subject.path };
      if (action === 'rename' && ref.newName) return { type: 'rename_item', path: subject.path, newName: ref.newName };
      if (action === 'copy' && ref.destinationPath) return { type: 'copy_item', path: subject.path, destination: ref.destinationPath };
      if (action === 'move' && ref.destinationPath) return { type: 'move_item', path: subject.path, destination: ref.destinationPath };
      if (action === 'list' || action === 'search' || action === 'create_folder') {
        return `${baseName(subject.path)} is a file. Say "open it" to open it.`;
      }
      return 'What should the new name be? Say "rename it to <new name>".';
    case 'folder':
      if (action === 'open' || action === 'list') return { type: 'list_dir', path: subject.path };
      if (action === 'delete') return { type: 'delete_item', path: subject.path };
      if (action === 'rename' && ref.newName) return { type: 'rename_item', path: subject.path, newName: ref.newName };
      if (action === 'create_folder' && ref.name) return { type: 'create_folder', path: subject.path, name: ref.name };
      if (action === 'close') return 'Folders cannot be closed. You can close apps or open files.';
      if (action === 'search' && ref.query) return { type: 'search_files', path: subject.path, query: ref.query };
      if (action === 'move' && ref.destinationPath) return { type: 'move_item', path: subject.path, destination: ref.destinationPath };
      if (action === 'copy') return 'Only files can be copied, not folders. You can move a folder instead.';
      return 'What should the new name be? Say "rename it to <new name>".';
  }
}

function single(action: RefAction, subject: Subject, ref: RefIntent): Resolution {
  const result = intentFor(action, subject, ref);
  return typeof result === 'string' ? error(result) : { kind: 'intent', intent: result };
}

function choose(action: RefAction, subjects: Subject[], ref: RefIntent, question: string): Resolution {
  const choices: Choice[] = [];
  for (const subject of subjects.slice(0, MAX_CHOICES)) {
    const result = intentFor(action, subject, ref);
    if (typeof result !== 'string') {
      choices.push({ label: describeSubject(subject), intent: result });
    }
  }
  if (choices.length === 0) {
    return error(`I can't ${ACTION_WORDS[action]} any of those.`);
  }
  if (choices.length === 1) {
    return { kind: 'intent', intent: choices[0].intent };
  }
  return { kind: 'choose', question, choices };
}

function itemSubject(item: ListedItem): Subject {
  return item.type === 'directory' ? { kind: 'folder', path: item.path } : { kind: 'file', path: item.path };
}

function matchByName(items: ListedItem[], name: string): ListedItem[] {
  const wanted = name.trim().toLowerCase();
  const exact = items.filter(i => i.name.toLowerCase() === wanted);
  if (exact.length) return exact;
  const withoutExtension = items.filter(i => i.name.toLowerCase().replace(/\.[^.]+$/, '') === wanted);
  if (withoutExtension.length) return withoutExtension;
  return items.filter(i => i.name.toLowerCase().includes(wanted));
}

/**
 * A source given as a full path. It is treated as a file here; for a move the
 * laptop checks whether it is a file or a folder, and copy refuses folders.
 */
function pathSubject(path: string): Subject {
  return { kind: 'file', path: normalizeWindowsPath(path) };
}

export class ContextResolver {
  constructor(
    private readonly context: ConversationContext,
    /** Allowed folders on the laptop (GET /files/allowed-roots). */
    private readonly getAllowedRoots: () => Promise<string[]>
  ) {}

  async resolve(input: RefIntent): Promise<Resolution> {
    let ref = input;
    if (ref.action === 'copy' || ref.action === 'move') {
      if (!ref.destination) {
        return error(`Where should I ${ref.action} it? Say for example "${ref.action} it to Documents".`);
      }
      const destination = await this.resolveDestination(ref.destination);
      if (destination.kind === 'error') return destination;
      ref = { ...ref, destinationPath: destination.path };
    }

    const target: RefTarget = ref.target;
    switch (target.kind) {
      case 'path': return single(ref.action, pathSubject(target.path), ref);
      case 'it': return this.resolveIt(ref);
      case 'folder': return this.resolveFolder(ref);
      case 'file': return this.resolveFile(ref);
      case 'parent': return this.resolveParent();
      case 'index': return this.resolveIndex(ref, target.index);
      case 'name': return this.resolveName(ref, target.name);
      case 'root': return this.resolveRoot(ref, target.name);
    }
  }

  private resolveIt(ref: RefIntent): Resolution {
    const subjects = this.context.lastSubjects;
    if (subjects.length === 0) {
      const listing = this.context.lastListing;
      if (listing && !listing.search && (ref.action === 'list' || ref.action === 'open')) {
        return { kind: 'intent', intent: { type: 'list_dir', path: listing.path } };
      }
      return error(`I'm not sure what you want to ${ACTION_WORDS[ref.action]}. Please name it, for example "close Chrome" or "open report.pdf".`);
    }

    if (subjects.length > 1) {
      return choose(ref.action, subjects, ref, `Which one should I ${ACTION_WORDS[ref.action]}?`);
    }

    const subject = subjects[0];
    // "it" after only looking inside a folder could mean the folder or an item in it.
    if ((ref.action === 'delete' || ref.action === 'move') && subject.kind === 'folder' && subject.listed) {
      return error(
        `"It" could mean the folder ${subject.path} or something inside it, so I won't guess. ` +
        `Say "${ref.action} that folder" for the folder itself, or "${ref.action} number 2" for an item from the list.`
      );
    }
    return single(ref.action, subject, ref);
  }

  private resolveFolder(ref: RefIntent): Resolution {
    const folder = this.context.lastFolder;
    if (!folder) {
      return error('Which folder? Say its full path (for example C:\\Users\\you\\Documents) or "list downloads" first.');
    }
    return single(ref.action, { kind: 'folder', path: folder }, ref);
  }

  private resolveFile(ref: RefIntent): Resolution {
    const file = this.context.lastFile;
    if (!file) {
      return error('Which file? Say its name after listing its folder, or its full path.');
    }
    return single(ref.action, { kind: 'file', path: file }, ref);
  }

  private resolveParent(): Resolution {
    const folder = this.context.lastFolder;
    if (!folder) {
      return error('Which folder should I go up from? List a folder first.');
    }
    const parent = parentPath(folder);
    if (!parent) {
      return error(`${folder} has no parent folder.`);
    }
    return { kind: 'intent', intent: { type: 'list_dir', path: parent } };
  }

  private resolveIndex(ref: RefIntent, index: number): Resolution {
    const listing = this.context.lastListing;
    if (listing) {
      const item = listing.items[index - 1];
      if (!item) {
        return error(`There is no item ${index}. The last list (${listing.path}) had ${listing.items.length} item(s).`);
      }
      return single(ref.action, itemSubject(item), ref);
    }
    const subjects = this.context.lastSubjects;
    if (subjects.length > 1 && subjects[index - 1]) {
      return single(ref.action, subjects[index - 1], ref);
    }
    return error('Number of what? List a folder first, for example "list downloads".');
  }

  private resolveName(ref: RefIntent, name: string): Resolution {
    const listing = this.context.lastListing;
    if (!listing) {
      return error(
        `Which folder is "${name}" in? Say its full path (for example C:\\Users\\you\\Documents\\${name}) ` +
        'or list its folder first.'
      );
    }
    const matches = matchByName(listing.items, name);
    if (matches.length === 0) {
      return error(`I couldn't find "${name}" in ${listing.path}. Check the name, or give the full path.`);
    }
    if (matches.length === 1) {
      return single(ref.action, itemSubject(matches[0]), ref);
    }
    return choose(ref.action, matches.map(itemSubject), ref, `Several items in ${listing.path} match "${name}". Which one?`);
  }

  private async resolveRoot(ref: RefIntent, name: string): Promise<Resolution> {
    const found = await this.findRoots(name);
    if (found.kind === 'error') return found;
    const action: RefAction = ref.action === 'open' ? 'list' : ref.action;
    if (action !== 'list' && action !== 'search') {
      return error(`${name} is one of the main folders I can use, so I won't ${ACTION_WORDS[action]} it. Pick something inside it.`);
    }
    const subjects = found.roots.map(path => ({ kind: 'folder', path }) as Subject);
    return subjects.length === 1
      ? single(action, subjects[0], ref)
      : choose(action, subjects, ref, `Which ${name} folder?`);
  }

  /** Allowed folders whose name is `name` (Documents, Downloads ...). */
  private async findRoots(name: string): Promise<{ kind: 'roots'; roots: string[] } | Extract<Resolution, { kind: 'error' }>> {
    let roots: string[];
    try {
      roots = await this.getAllowedRoots();
    } catch {
      return { kind: 'error', text: "I couldn't get the list of folders I'm allowed to use on your PC." };
    }
    const wanted = name.toLowerCase();
    const matches = roots.filter(root => baseName(root).toLowerCase() === wanted);
    if (matches.length > 0) {
      return { kind: 'roots', roots: matches };
    }
    const available = roots.length ? roots.map(r => `• ${r}`).join('\n') : '(none)';
    return { kind: 'error', text: `${name} is not one of the folders I can access. I can use:\n${available}` };
  }

  /** The folder a copy or move goes to. Never guesses between two folders. */
  private async resolveDestination(
    destination: RefDestination
  ): Promise<{ kind: 'path'; path: string } | Extract<Resolution, { kind: 'error' }>> {
    if (destination.kind === 'path') {
      return { kind: 'path', path: normalizeWindowsPath(destination.path) };
    }
    const found = await this.findRoots(destination.name);
    if (found.kind === 'error') return found;
    if (found.roots.length > 1) {
      return {
        kind: 'error',
        text: `There is more than one ${destination.name} folder:\n${found.roots.map(r => `• ${r}`).join('\n')}\nSay the full path instead.`
      };
    }
    return { kind: 'path', path: found.roots[0] };
  }
}
