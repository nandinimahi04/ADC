/**
 * conversation-context.ts
 * ---------------------------------------------------------------
 * Short-lived memory for follow-ups such as "close it", "open that
 * folder" or "delete the second one".
 *
 * - Only remembers targets of commands that succeeded on the laptop
 *   (app names and paths the agent returned), never file contents.
 * - Forgets everything after CONTEXT_TTL_MS or CONTEXT_MAX_TURNS
 *   messages, on "clear chat" and on disconnect.
 * - Lives in memory only; nothing is stored on the phone.
 * ---------------------------------------------------------------
 */

import { AppName } from '../chat-rules';

export const CONTEXT_TTL_MS = 2 * 60 * 1000;
export const CONTEXT_MAX_TURNS = 5;
export const MAX_REMEMBERED_ITEMS = 200;

export type Subject =
  | { kind: 'app'; app: AppName }
  | { kind: 'file'; path: string }
  /** listed = the user only looked inside it (so "it" is ambiguous for destructive actions). */
  | { kind: 'folder'; path: string; listed?: boolean };

export interface ListedItem {
  name: string;
  path: string;
  type: 'directory' | 'file';
}

export interface FolderListing {
  /** The folder that was listed, or a label such as 'search results for "tax"'. */
  path: string;
  items: ListedItem[];
  /** True for file search results (items from many folders; not a folder itself). */
  search?: boolean;
}

interface Remembered<T> {
  value: T;
  at: number;
  turn: number;
}

export class ConversationContext {
  private turn = 0;
  private subjects: Remembered<Subject[]> | null = null;
  private listing: Remembered<FolderListing> | null = null;
  private browser: Remembered<AppName> | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Call once per user message. */
  nextTurn(): void {
    this.turn++;
  }

  clear(): void {
    this.subjects = null;
    this.listing = null;
    this.browser = null;
  }

  /** Targets of the most recent command(s) of the last turn that had targets. */
  rememberSubjects(subjects: Subject[], replace: boolean): void {
    if (subjects.length === 0) return;
    const current = !replace && this.subjects && this.subjects.turn === this.turn ? this.subjects.value : [];
    const merged = [...current];
    for (const subject of subjects) {
      if (!merged.some(existing => sameSubject(existing, subject))) {
        merged.push(subject);
      }
    }
    this.subjects = this.wrap(merged);
  }

  rememberListing(listing: FolderListing): void {
    this.listing = this.wrap({ ...listing, items: listing.items.slice(0, MAX_REMEMBERED_ITEMS) });
  }

  rememberBrowser(app: AppName): void {
    this.browser = this.wrap(app);
  }

  /** Forget a path that was deleted (and anything inside it). */
  forgetPath(path: string): void {
    const lower = path.toLowerCase();
    const affected = (p: string) => p.toLowerCase() === lower || p.toLowerCase().startsWith(`${lower}\\`);
    if (this.subjects) {
      const kept = this.subjects.value.filter(s => s.kind === 'app' || !affected(s.path));
      this.subjects = kept.length ? { ...this.subjects, value: kept } : null;
    }
    if (this.listing) {
      if (affected(this.listing.value.path)) {
        this.listing = null;
      } else {
        this.listing = {
          ...this.listing,
          value: { ...this.listing.value, items: this.listing.value.items.filter(i => !affected(i.path)) }
        };
      }
    }
  }

  get lastSubjects(): Subject[] {
    return this.fresh(this.subjects) ?? [];
  }

  get lastListing(): FolderListing | null {
    return this.fresh(this.listing);
  }

  get lastBrowser(): AppName | null {
    return this.fresh(this.browser);
  }

  /** Most recent folder: a listed folder, or a folder subject. */
  get lastFolder(): string | null {
    const folderSubject = [...this.lastSubjects].reverse().find(s => s.kind === 'folder');
    if (folderSubject && folderSubject.kind === 'folder') {
      return folderSubject.path;
    }
    const listing = this.lastListing;
    return listing && !listing.search ? listing.path : null;
  }

  get lastFile(): string | null {
    const fileSubject = [...this.lastSubjects].reverse().find(s => s.kind === 'file');
    return fileSubject && fileSubject.kind === 'file' ? fileSubject.path : null;
  }

  private wrap<T>(value: T): Remembered<T> {
    return { value, at: this.now(), turn: this.turn };
  }

  private fresh<T>(entry: Remembered<T> | null): T | null {
    if (!entry) return null;
    if (this.now() - entry.at > CONTEXT_TTL_MS || this.turn - entry.turn > CONTEXT_MAX_TURNS) {
      return null;
    }
    return entry.value;
  }
}

function sameSubject(a: Subject, b: Subject): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'app' && b.kind === 'app') return a.app === b.app;
  if (a.kind !== 'app' && b.kind !== 'app') return a.path.toLowerCase() === b.path.toLowerCase();
  return false;
}
