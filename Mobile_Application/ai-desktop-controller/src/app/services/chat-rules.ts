/**
 * chat-rules.ts
 * ---------------------------------------------------------------
 * Rule-based NLP parser for AI Chat.
 * Pure functions only (no Angular, no network) so it is easy to
 * read, extend and test.
 * ---------------------------------------------------------------
 */

import { parseDomainRules } from './chat/rules';

export type AppName = 'chrome' | 'edge' | 'firefox' | 'notepad' | 'vscode' | 'calculator';
export type PowerCommand = 'shutdown' | 'restart' | 'lock' | 'sleep';
export type MouseButton = 'left' | 'right' | 'middle';
export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/** Browser controls, sent as fixed keyboard shortcuts to the window in front. */
export type BrowserAction =
  | 'new_tab' | 'close_tab' | 'next_tab' | 'previous_tab' | 'go_to_tab' | 'last_tab'
  | 'refresh' | 'back' | 'forward';

export type WebBrowser = 'chrome' | 'edge' | 'firefox';
export type SearchEngine = 'google' | 'bing' | 'duckduckgo';

/** What a follow-up ("close it", "open the second one") wants to do. */
export type RefAction = 'open' | 'close' | 'delete' | 'rename' | 'list' | 'create_folder' | 'copy' | 'move' | 'search';

/** Where a copy or move goes: a full path, or a well-known allowed folder by name. */
export type RefDestination =
  | { kind: 'path'; path: string }
  | { kind: 'root'; name: string };

/** What a follow-up refers to. Resolved by ContextResolver; never sent to the laptop as-is. */
export type RefTarget =
  | { kind: 'it' }
  | { kind: 'folder' }
  | { kind: 'file' }
  | { kind: 'parent' }
  | { kind: 'index'; index: number }
  | { kind: 'name'; name: string }
  | { kind: 'root'; name: string }
  | { kind: 'path'; path: string };

export type Intent =
  | { type: 'open_app'; app: AppName }
  | { type: 'close_app'; app: AppName }
  | { type: 'power'; command: PowerCommand }
  | { type: 'cleanup_temp' }
  | { type: 'battery' }
  | { type: 'cpu' }
  | { type: 'temperature' }
  | { type: 'memory' }
  | { type: 'system_info' }
  | { type: 'connection' }
  | { type: 'type_text'; text: string }
  | { type: 'press_key'; key: string; label?: string }
  | { type: 'key_combo'; keys: string[]; label?: string }
  | { type: 'mouse_move'; x?: number; y?: number; dx?: number; dy?: number }
  | { type: 'mouse_click'; button: MouseButton; double?: boolean; x?: number; y?: number }
  | {
      type: 'mouse_drag';
      fromX?: number;
      fromY?: number;
      toX?: number;
      toY?: number;
      dx?: number;
      dy?: number;
      button?: MouseButton;
    }
  | { type: 'mouse_scroll'; amount: number; direction: ScrollDirection }
  | { type: 'list_drives' }
  | { type: 'list_dir'; path: string }
  | { type: 'open_file'; path: string }
  | { type: 'close_file'; path: string }
  | { type: 'create_folder'; path: string; name: string }
  | { type: 'rename_item'; path: string; newName: string }
  | { type: 'delete_item'; path: string }
  | { type: 'show_logs'; limit?: number }
  | { type: 'clear_logs' }
  | { type: 'browser'; action: BrowserAction; tab?: number }
  | { type: 'allowed_roots' }
  | { type: 'device_info' }
  | { type: 'show_settings' }
  | { type: 'open_website'; url: string; browser?: WebBrowser }
  | { type: 'web_search'; query: string; engine?: SearchEngine; browser?: WebBrowser }
  | { type: 'list_apps' }
  | { type: 'switch_app'; app: string }
  | { type: 'search_files'; query: string; path?: string }
  | { type: 'copy_item'; path: string; destination: string }
  | { type: 'move_item'; path: string; destination: string }
  | { type: 'clipboard_read' }
  | { type: 'clipboard_clear' }
  | {
      type: 'ref';
      action: RefAction;
      target: RefTarget;
      newName?: string;
      name?: string;
      /** Search text, for action "search". */
      query?: string;
      /** Where to copy or move to, for actions "copy" and "move". */
      destination?: RefDestination;
    }
  | { type: 'disconnect' }
  | { type: 'help' }
  | { type: 'greeting' }
  | { type: 'thanks' }
  | { type: 'clear_chat' }
  | { type: 'need_app' }
  | { type: 'unknown_app'; name: string }
  | { type: 'unknown'; text: string };

export const APP_LABELS: Record<AppName, string> = {
  chrome: 'Google Chrome',
  edge: 'Microsoft Edge',
  firefox: 'Mozilla Firefox',
  notepad: 'Notepad',
  vscode: 'VS Code',
  calculator: 'Calculator'
};

export const POWER_LABELS: Record<PowerCommand, { ask: string; done: string }> = {
  shutdown: { ask: 'shut down', done: 'Shutting down your PC…' },
  restart: { ask: 'restart', done: 'Restarting your PC…' },
  lock: { ask: 'lock', done: 'Your PC is locked.' },
  sleep: { ask: 'put to sleep', done: 'Putting your PC to sleep…' }
};

export const HELP_TEXT =
  `Here's everything I can do on your PC:\n` +
  `• Apps (open & close) – "open Chrome", "open Edge", "open Firefox", "close Notepad", "open VS Code", "open Calculator"\n` +
  `• Browser – "new tab", "close tab", "next tab", "previous tab", "go to tab 3", "refresh", "go back", "go forward"\n` +
  `• Folders – "list downloads", "open the second one", "open that folder", "go up", "which folders can you access"\n` +
  `• Follow-ups – "close it", "rename it to notes.txt", "delete number 2" (deleting always asks first)\n` +
  `• Websites – "open youtube.com", "go to github.com in edge", "search the web for cheap flights", "google weather today", "search youtube for lofi music"\n` +
  `• Open apps – "what apps are open", "switch to chrome", "bring VS Code to the front"\n` +
  `• Find & copy files – "find report.pdf", "find budget in downloads", "copy it to Documents", "move number 2 to Desktop" (moving always asks first)\n` +
  `• Clipboard – "show the clipboard", "clear the clipboard" (both ask first; clipboard text is never saved in the chat)\n` +
  `• Laptop – "which laptop am I connected to", "show agent settings"\n` +
  `• Power – "lock pc", "sleep", "restart", "shutdown" (always asks confirmation)\n` +
  `• System & Maintenance – "system info", "cpu", "temperature", "ram", "battery", "clean temp files", "am I connected?"\n` +
  `• Keyboard – "type Hello World", "press enter", "press ctrl+c", "copy", "paste", "save", "screenshot", "volume up", "mute"\n` +
  `• Mouse – "click", "right click", "double click", "move mouse to 500, 300", "move mouse left 50", "drag mouse from 100, 100 to 300, 300", "scroll down 5"\n` +
  `• Files – "list drives", "list files in C:\\Users", "open file C:\\path\\doc.txt", "close file C:\\path\\doc.txt", "create folder Docs in C:\\temp", "rename C:\\temp\\a.txt to b.txt", "delete file C:\\temp\\a.txt"\n` +
  `• Logs & Session – "show logs", "clear logs", "disconnect", "clear chat"\n` +
  `• Combine – "open notepad and type Hello!"`;

// ------------------------------------------------------------------
// WORD LISTS & ALIASES
// ------------------------------------------------------------------

const APP_ALIASES: Record<AppName, string[]> = {
  chrome: ['chrome', 'google chrome', 'chrome browser', 'browser', 'web browser', 'internet', 'google', 'google browser'],
  edge: ['edge', 'microsoft edge', 'ms edge', 'msedge', 'edge browser', 'microsoft browser'],
  firefox: ['firefox', 'mozilla firefox', 'mozilla', 'fire fox', 'firefox browser'],
  notepad: ['notepad', 'note pad', 'text editor', 'plain text editor', 'windows notepad'],
  vscode: ['vscode', 'vs code', 'visual studio code', 'visualstudio code', 'visualstudio', 'visual studio', 'visual code', 'code editor', 'code'],
  calculator: ['calculator', 'windows calculator', 'calc', 'calci']
};

/** The app a whole name refers to ("vs code" -> vscode), or null. Exact aliases only, no guessing. */
export function appForName(name: string): AppName | null {
  const value = name.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const app of Object.keys(APP_ALIASES) as AppName[]) {
    if (APP_ALIASES[app].includes(value)) return app;
  }
  return null;
}

const FUZZY_APP_WORDS: Array<[string, AppName]> = [
  ['chrome', 'chrome'],
  ['browser', 'chrome'],
  ['microsoft edge', 'edge'],
  ['firefox', 'firefox'],
  ['mozilla', 'firefox'],
  ['notepad', 'notepad'],
  ['vscode', 'vscode'],
  ['calculator', 'calculator']
];

const OPEN_VERBS = new Set([
  'open', 'launch', 'start', 'run', 'execute', 'load', 'boot', 'fire', 'bring', 'begin', 'opening'
]);

const CLOSE_VERBS = new Set([
  'close', 'quit', 'exit', 'kill', 'terminate', 'end', 'stop', 'closing'
]);

const FILLERS = new Set([
  'please', 'pls', 'plz', 'kindly', 'can', 'could', 'would', 'will', 'you', 'u',
  'the', 'a', 'an', 'my', 'me', 'for', 'to', 'now', 'just', 'right', 'quickly',
  'asap', 'jarvis', 'bro', 'buddy', 'i', 'want', 'need', 'wanna', 'like', 'let',
  'lets', 'go', 'ahead', 'it', 'up', 'app', 'application', 'software', 'program',
  'on', 'pc', 'computer', 'laptop', 'desktop', 'system', 'whats', 'what', 'is', 'check', 'show', 'tell', 'get'
]);

const GREETING_WORDS = new Set([
  'hi', 'hii', 'hello', 'hey', 'yo', 'good', 'morning', 'afternoon', 'evening',
  'namaste', 'there', 'jarvis'
]);

const IGNORE_FOR_UNKNOWN = new Set([...OPEN_VERBS, ...CLOSE_VERBS, ...GREETING_WORDS]);

const SINGLE_KEY_ALIASES: Record<string, string> = {
  enter: 'enter',
  return: 'return',
  esc: 'escape',
  escape: 'escape',
  tab: 'tab',
  space: 'space',
  spacebar: 'space',
  backspace: 'backspace',
  delete: 'delete',
  del: 'delete',
  insert: 'insert',
  ins: 'insert',
  home: 'home',
  end: 'end',
  pageup: 'pageup',
  pgup: 'pageup',
  pagedown: 'pagedown',
  pgdn: 'pagedown',
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  capslock: 'capslock',
  numlock: 'numlock',
  scrolllock: 'scrolllock',
  pause: 'pause',
  printscreen: 'printscreen',
  prtsc: 'printscreen',
  menu: 'menu',
  win: 'win',
  windows: 'win',
  mute: 'mute',
  unmute: 'mute',
  volumemute: 'mute',
  volumeup: 'volumeup',
  volumedown: 'volumedown',
  play: 'audioplay',
  pausemedia: 'audiopause',
  stopmedia: 'audiostop',
  next: 'audionext',
  prev: 'audioprev',
  previous: 'audioprev'
};

for (let i = 1; i <= 24; i++) {
  SINGLE_KEY_ALIASES[`f${i}`] = `f${i}`;
}

const MODIFIER_ALIASES: Record<string, string> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  shift: 'shift',
  win: 'win',
  windows: 'win',
  cmd: 'cmd',
  super: 'super',
  meta: 'meta'
};

// ------------------------------------------------------------------
// TEXT & TYPO HELPERS
// ------------------------------------------------------------------

export function cleanText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/shut\s+down/g, 'shutdown')
    .replace(/(power|switch|turn)\s+off/g, 'shutdown')
    .replace(/[^a-z0-9\s,&+;:/\\._-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripPunctuation(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/shut\s+down/g, 'shutdown')
    .replace(/(power|switch|turn)\s+off/g, 'shutdown')
    .replace(/[^a-z0-9\s,&+;]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function distance(a: string, b: string): number {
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

function maxTypos(word: string): number {
  return word.length <= 7 ? 1 : 2;
}

function hasWord(tokens: string[], word: string, fuzzy = false): boolean {
  return tokens.some(
    (t) => t === word || (fuzzy && t.length >= 5 && distance(t, word) <= maxTypos(word))
  );
}

function hasAny(tokens: string[], words: string[]): boolean {
  return words.some((w) => tokens.includes(w));
}

function findApps(text: string, tokens: string[]): AppName[] {
  const found = new Set<AppName>();
  const padded = ` ${text} `;

  const matched: Array<[AppName, string]> = [];
  (Object.keys(APP_ALIASES) as AppName[]).forEach((app) => {
    APP_ALIASES[app]
      .filter((alias) => padded.includes(` ${alias} `))
      .forEach((alias) => matched.push([app, alias]));
  });
  // A longer alias wins over a shorter one it contains ("microsoft browser" is Edge, not "browser").
  matched
    .filter(([app, alias]) => !matched.some(([other, longer]) =>
      other !== app && longer.length > alias.length && ` ${longer} `.includes(` ${alias} `)))
    .forEach(([app]) => found.add(app));
  const exactMatches = found.size;

  tokens.forEach((token) => {
    if (token.length < 5 || exactMatches > 0) return;
    FUZZY_APP_WORDS.forEach(([word, app]) => {
      if (distance(token, word) <= maxTypos(word)) found.add(app);
    });
  });

  return Array.from(found);
}

// ------------------------------------------------------------------
// YES / NO (used for confirmations)
// ------------------------------------------------------------------

const YES = /^(yes|y|yeah|yep|yup|sure|ok|okay|confirm|confirmed|proceed|do it|go ahead|please do|yes please|continue|haan|ha)$/;
const NO = /^(no|n|nope|nah|cancel|stop|abort|dont|do not|never mind|nevermind|leave it|na|nahi)$/;

export function isYes(text: string): boolean {
  return YES.test(stripPunctuation(text));
}

export function isNo(text: string): boolean {
  return NO.test(stripPunctuation(text));
}

// ------------------------------------------------------------------
// SPECIALIZED PARSERS (Preserve case, paths, coordinates)
// ------------------------------------------------------------------

function trimQuotes(value: string): string {
  return value.trim().replace(/^["']|["']$/g, '').trim();
}

function parseTypeCommand(raw: string): Intent | null {
  const match = raw.match(/^(?:please\s+)?(?:type\s+text|enter\s+text|type|write)\s*[:\-]?\s+([\s\S]+)$/i);
  if (!match) return null;

  let text = match[1].trim();
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
  ) {
    text = text.slice(1, -1);
  }
  return text ? { type: 'type_text', text } : null;
}

function parseFileCommand(raw: string): Intent | null {
  const trimmed = raw.trim();

  // list drives
  if (/^(?:please\s+)?(?:list|show|get|open|check)?\s*(?:all\s+)?drives?$/i.test(trimmed)) {
    return { type: 'list_drives' };
  }

  // create folder <name> in <path>
  const mkdirMatch = trimmed.match(
    /^(?:please\s+)?(?:create|make|new)\s+(?:a\s+)?(?:folder|dir|directory)\s+["']?([^"'\\/:*?"<>|]+)["']?\s+(?:in|inside|at|under)\s+(.+)$/i
  );
  if (mkdirMatch) {
    return {
      type: 'create_folder',
      name: mkdirMatch[1].trim(),
      path: trimQuotes(mkdirMatch[2])
    };
  }

  // rename <path> to <newName>
  const renameMatch = trimmed.match(
    /^(?:please\s+)?rename\s+(?:(?:file|folder|item)\s+)?(.+?)\s+(?:to|as)\s+(.+)$/i
  );
  if (renameMatch && /[A-Za-z]:[\\/]/.test(renameMatch[1])) {
    return {
      type: 'rename_item',
      path: trimQuotes(renameMatch[1]),
      newName: trimQuotes(renameMatch[2])
    };
  }

  // delete file/folder <path>
  const deleteMatch = trimmed.match(
    /^(?:please\s+)?(?:delete|remove|erase)\s+(?:file|folder|directory|dir|item)?\s*(.+)$/i
  );
  if (deleteMatch && /[A-Za-z]:[\\/]/.test(deleteMatch[1])) {
    return {
      type: 'delete_item',
      path: trimQuotes(deleteMatch[1])
    };
  }

  // list files in <path> / open folder <path>
  const listMatch = trimmed.match(
    /^(?:please\s+)?(?:list|show|browse|view|open)\s+(?:files\s+in|folder|directory|dir|in)?\s*(.+)$/i
  );
  if (listMatch && /^[A-Za-z]:[\\/]/.test(trimQuotes(listMatch[1]))) {
    const candidate = trimQuotes(listMatch[1]);
    if (/^(?:open)\s+(?:files?\s+)?/i.test(trimmed) && !/\b(?:folder|directory|dir|files)\b/i.test(trimmed)) {
      return { type: 'open_file', path: candidate };
    }
    return { type: 'list_dir', path: candidate };
  }

  // open file <path>
  const openFileMatch = trimmed.match(/^(?:please\s+)?open\s+file\s+(.+)$/i);
  if (openFileMatch) {
    return { type: 'open_file', path: trimQuotes(openFileMatch[1]) };
  }

  // close file <path>
  const closeFileMatch = trimmed.match(/^(?:please\s+)?close\s+(?:file\s+)?(.+)$/i);
  if (closeFileMatch && /[A-Za-z]:[\\/]/.test(closeFileMatch[1])) {
    return { type: 'close_file', path: trimQuotes(closeFileMatch[1]) };
  }

  return null;
}

function parseMouseCommand(raw: string): Intent | null {
  const lower = raw.trim().toLowerCase().replace(/\s+/g, ' ');

  // Drag: "drag mouse from 100, 100 to 400, 300" or "drag mouse to 400, 300" or "drag mouse right 100"
  const dragFromTo = lower.match(
    /^(?:please\s+)?(?:(left|right|middle)\s+)?drag(?:\s+mouse|\s+cursor)?\s+from\s+(-?\d+)\s*[,\s]\s*(-?\d+)\s+to\s+(-?\d+)\s*[,\s]\s*(-?\d+)$/
  );
  if (dragFromTo) {
    return {
      type: 'mouse_drag',
      button: (dragFromTo[1] as MouseButton | undefined) ?? 'left',
      fromX: Number(dragFromTo[2]),
      fromY: Number(dragFromTo[3]),
      toX: Number(dragFromTo[4]),
      toY: Number(dragFromTo[5])
    };
  }

  const dragTo = lower.match(
    /^(?:please\s+)?(?:(left|right|middle)\s+)?drag(?:\s+mouse|\s+cursor)?\s+to\s+(-?\d+)\s*[,\s]\s*(-?\d+)$/
  );
  if (dragTo) {
    return {
      type: 'mouse_drag',
      button: (dragTo[1] as MouseButton | undefined) ?? 'left',
      toX: Number(dragTo[2]),
      toY: Number(dragTo[3])
    };
  }

  const dragRel = lower.match(
    /^(?:please\s+)?drag(?:\s+mouse|\s+cursor)?\s+(left|right|up|down)\s+(\d+)$/
  );
  if (dragRel) {
    const dist = Number(dragRel[2]);
    const dir = dragRel[1];
    return {
      type: 'mouse_drag',
      dx: dir === 'left' ? -dist : dir === 'right' ? dist : 0,
      dy: dir === 'up' ? -dist : dir === 'down' ? dist : 0
    };
  }

  // Move: "move mouse to 500, 300" / "move mouse left 50"
  const moveAbs = lower.match(
    /^(?:please\s+)?move(?:\s+the)?\s+(?:mouse|cursor|pointer)\s+(?:to|at)\s+(-?\d+)\s*[,\s]\s*(-?\d+)$/
  );
  if (moveAbs) {
    return {
      type: 'mouse_move',
      x: Number(moveAbs[1]),
      y: Number(moveAbs[2])
    };
  }

  const moveRel = lower.match(
    /^(?:please\s+)?move(?:\s+the)?\s+(?:mouse|cursor|pointer)\s+(left|right|up|down)(?:\s+(?:by\s+)?(\d+))?$/
  );
  if (moveRel) {
    const dist = moveRel[2] ? Number(moveRel[2]) : 50;
    const dir = moveRel[1];
    return {
      type: 'mouse_move',
      dx: dir === 'left' ? -dist : dir === 'right' ? dist : 0,
      dy: dir === 'up' ? -dist : dir === 'down' ? dist : 0
    };
  }

  // Double click
  const dblClickAt = lower.match(
    /^(?:please\s+)?double[\s-]*click(?:\s+mouse)?(?:\s+(?:at|on)\s+(-?\d+)\s*[,\s]\s*(-?\d+))?$/
  );
  if (dblClickAt) {
    return {
      type: 'mouse_click',
      button: 'left',
      double: true,
      ...(dblClickAt[1] !== undefined ? { x: Number(dblClickAt[1]), y: Number(dblClickAt[2]) } : {})
    };
  }

  // Single click
  const clickMatch = lower.match(
    /^(?:please\s+)?(?:(left|right|middle)\s+)?click(?:\s+mouse)?(?:\s+(?:at|on)\s+(-?\d+)\s*[,\s]\s*(-?\d+))?$/
  );
  if (clickMatch) {
    return {
      type: 'mouse_click',
      button: (clickMatch[1] as MouseButton | undefined) ?? 'left',
      ...(clickMatch[2] !== undefined ? { x: Number(clickMatch[2]), y: Number(clickMatch[3]) } : {})
    };
  }

  // Scroll
  const scrollMatch = lower.match(
    /^(?:please\s+)?scroll(?:\s+mouse)?\s+(up|down|left|right)(?:\s+(?:by\s+)?(\d+))?$/
  );
  if (scrollMatch) {
    return {
      type: 'mouse_scroll',
      direction: scrollMatch[1] as ScrollDirection,
      amount: scrollMatch[2] ? Math.max(1, Number(scrollMatch[2])) : 3
    };
  }

  return null;
}

function parseKeyboardShortcutOrKey(raw: string): Intent | null {
  const lower = raw.trim().toLowerCase().replace(/\s+/g, ' ');

  // Explicit combination: "press ctrl+c", "ctrl + shift + esc", "alt+tab"
  const comboMatch = lower.match(
    /^(?:please\s+)?(?:press|hit|send|do)?\s*([a-z0-9]+(?:\s*\+\s*[a-z0-9]+)+)$/
  );
  if (comboMatch) {
    const parts = comboMatch[1].split('+').map(p => p.trim()).filter(Boolean);
    const mapped = parts.map(p => MODIFIER_ALIASES[p] || SINGLE_KEY_ALIASES[p] || p);
    const hasModifier = mapped.some(k => k in MODIFIER_ALIASES);
    if (mapped.length >= 2 && hasModifier) {
      return {
        type: 'key_combo',
        keys: mapped,
        label: mapped.map(k => k.toUpperCase()).join(' + ')
      };
    }
  }

  // Explicit single key: "press enter", "hit esc", "press f5"
  const pressMatch = lower.match(/^(?:please\s+)?(?:press|hit|tap|send)\s+(?:the\s+)?([a-z0-9]+)(?:\s+key)?$/);
  if (pressMatch) {
    const rawKey = pressMatch[1];
    const resolved = SINGLE_KEY_ALIASES[rawKey] || (/^[a-z0-9]$/.test(rawKey) ? rawKey : null);
    if (resolved) {
      return { type: 'press_key', key: resolved, label: rawKey.toUpperCase() };
    }
  }

  // Natural-language shortcuts & media keys
  const stripped = stripPunctuation(raw);
  if (/^(?:copy|copy that|copy selection)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 'c'], label: 'Ctrl + C' };
  }
  if (/^(?:paste|paste it)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 'v'], label: 'Ctrl + V' };
  }
  if (/^(?:cut|cut selection)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 'x'], label: 'Ctrl + X' };
  }
  if (/^(?:select all)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 'a'], label: 'Ctrl + A' };
  }
  if (/^(?:undo)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 'z'], label: 'Ctrl + Z' };
  }
  if (/^(?:redo)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 'y'], label: 'Ctrl + Y' };
  }
  if (/^(?:save|save file)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 's'], label: 'Ctrl + S' };
  }
  if (/^(?:new tab)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 't'], label: 'Ctrl + T' };
  }
  if (/^(?:close tab)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 'w'], label: 'Ctrl + W' };
  }
  if (/^(?:alt tab|switch window|switch app)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['alt', 'tab'], label: 'Alt + Tab' };
  }
  if (/^(?:show desktop|minimize all|minimise all)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['win', 'd'], label: 'Win + D' };
  }
  if (/^(?:task manager|open task manager)$/.test(stripped)) {
    return { type: 'key_combo', keys: ['ctrl', 'shift', 'escape'], label: 'Ctrl + Shift + Esc' };
  }
  if (/^(?:take screenshot|screenshot|print screen|printscreen)$/.test(stripped)) {
    return { type: 'press_key', key: 'printscreen', label: 'Print Screen' };
  }
  if (/^(?:volume up|increase volume|louder)$/.test(stripped)) {
    return { type: 'press_key', key: 'volumeup', label: 'Volume Up' };
  }
  if (/^(?:volume down|decrease volume|quieter|lower volume)$/.test(stripped)) {
    return { type: 'press_key', key: 'volumedown', label: 'Volume Down' };
  }
  if (/^(?:mute|unmute|toggle mute|mute audio|mute volume)$/.test(stripped)) {
    return { type: 'press_key', key: 'mute', label: 'Mute' };
  }
  if (/^(?:play|play music|resume music)$/.test(stripped)) {
    return { type: 'press_key', key: 'audioplay', label: 'Play' };
  }
  if (/^(?:pause|pause music)$/.test(stripped)) {
    return { type: 'press_key', key: 'audiopause', label: 'Pause' };
  }
  if (/^(?:next track|next song|skip track)$/.test(stripped)) {
    return { type: 'press_key', key: 'audionext', label: 'Next Track' };
  }
  if (/^(?:prev track|previous track|previous song)$/.test(stripped)) {
    return { type: 'press_key', key: 'audioprev', label: 'Previous Track' };
  }

  return null;
}

// ------------------------------------------------------------------
// CLAUSE SPLITTER & MAIN PARSER
// ------------------------------------------------------------------

const COORD_COMMA_PLACEHOLDER = '__ADC_COORD_COMMA__';
const URL_AMP_PLACEHOLDER = '__ADC_URL_AMP__';
const URL_SEMI_PLACEHOLDER = '__ADC_URL_SEMI__';
/** Messages that are one web search from start to end. */
const WEB_SEARCH_START =
  /^(?:(?:please|now|ok|okay|hey)\s+)*(?:search\s+(?:the\s+)?(?:web|internet|online|google|bing)\b|search\s+(?:youtube|wikipedia|amazon|github)\s+for\b|google\s+(?!chrome\b)\S|bing\s+\S|look\s+up\s+\S|lookup\s+\S|search\s+for\s+\S)/i;

function splitIntoClauses(message: string): string[] {
  const trimmed = message.trim();
  if (!trimmed) return [];

  // If the entire message is a typing command, never split on commas or "and".
  if (/^(?:please\s+)?(?:type\s+text|enter\s+text|type|write)\s*[:\-]?\s+/i.test(trimmed)) {
    return [trimmed];
  }

  // Handle chained command ending in "... then/and type <text>" without splitting inside <text>.
  const chainTypeMatch = trimmed.match(
    /^([\s\S]+?)\s+(?:and\s+then|then|and)\s+((?:type\s+text|enter\s+text|type|write)\s*[:\-]?\s+[\s\S]+)$/i
  );
  if (chainTypeMatch) {
    return [...splitIntoClauses(chainTypeMatch[1]), chainTypeMatch[2].trim()];
  }

  // A web search keeps its whole text: "search for salt and pepper" is one search.
  if (WEB_SEARCH_START.test(trimmed)) {
    return [trimmed];
  }
  const chainSearchMatch = trimmed.match(
    /^([\s\S]+?)\s+(?:and\s+then|then|and)\s+((?:search|google|look\s+up|lookup)\s+[\s\S]+)$/i
  );
  if (chainSearchMatch) {
    return [...splitIntoClauses(chainSearchMatch[1]), chainSearchMatch[2].trim()];
  }

  // Protect commas inside coordinate pairs like "500, 300" before splitting,
  // and & ; , inside web addresses ("example.com/?a=1&b=2").
  const shielded = trimmed
    .replace(/(-?\d+)\s*,\s*(-?\d+)/g, `$1${COORD_COMMA_PLACEHOLDER}$2`)
    .replace(/\S*[./]\S*[?&=]\S*/g, url => url.replace(/&/g, URL_AMP_PLACEHOLDER).replace(/;/g, URL_SEMI_PLACEHOLDER));

  return shielded
    .split(/\s*(?:,|&|;|\band then\b|\bthen\b|\bafter that\b|\balso\b|\band\b)\s*/i)
    .map(c => c
      .replace(new RegExp(COORD_COMMA_PLACEHOLDER, 'g'), ', ')
      .replace(new RegExp(URL_AMP_PLACEHOLDER, 'g'), '&')
      .replace(new RegExp(URL_SEMI_PLACEHOLDER, 'g'), ';')
      .trim())
    .filter(Boolean);
}

/** Turn one message into a list of intents (max 5). */
export function parseMessage(message: string): Intent[] {
  const clauses = splitIntoClauses(message);
  const intents: Intent[] = [];

  clauses.forEach((clause) => intents.push(...parseClause(clause)));

  if (intents.length === 0) {
    return [{ type: 'unknown', text: message.trim() }];
  }
  return intents.slice(0, 5);
}

function parseClause(rawClause: string): Intent[] {
  // 1. Raw-case / raw-path / raw-coordinate intents first
  const typeIntent = parseTypeCommand(rawClause);
  if (typeIntent) return [typeIntent];

  // Domain modules (browser, laptop queries, follow-ups, file names).
  const domainIntents = parseDomainRules(rawClause, { appForName });
  if (domainIntents) return domainIntents;

  const fileIntent = parseFileCommand(rawClause);
  if (fileIntent) return [fileIntent];

  const mouseIntent = parseMouseCommand(rawClause);
  if (mouseIntent) return [mouseIntent];

  const keyIntent = parseKeyboardShortcutOrKey(rawClause);
  if (keyIntent) return [keyIntent];

  // 2. Normalized natural-language matching
  const cleaned = stripPunctuation(rawClause);
  const raw = cleaned.split(' ').filter(Boolean);
  const tokens = raw.filter((w) => !FILLERS.has(w));
  const text = tokens.join(' ');

  if (raw.length === 0) return [];

  // greeting only
  if (raw.every((w) => GREETING_WORDS.has(w))) return [{ type: 'greeting' }];

  // clear chat
  if (/\b(clear|delete|reset|erase)\b.*\b(chat|messages|conversation)\b/.test(text)) {
    return [{ type: 'clear_chat' }];
  }

  // clear logs / desktop history
  if (/\b(clear|delete|reset|erase)\b.*\b(logs|history)\b/.test(text)) {
    return [{ type: 'clear_logs' }];
  }

  // show logs / history
  if (
    hasAny(tokens, ['logs', 'log', 'history']) &&
    !tokens.includes('chat')
  ) {
    return [{ type: 'show_logs', limit: 10 }];
  }

  // disconnect / unpair
  if (hasAny(tokens, ['disconnect', 'unpair'])) {
    return [{ type: 'disconnect' }];
  }

  // help
  if (
    hasAny(tokens, ['help', 'commands', 'examples', 'guide', 'instructions']) ||
    /what (can|do|could) (you|i)/.test(cleaned)
  ) {
    return [{ type: 'help' }];
  }

  // thanks
  if (hasAny(tokens, ['thanks', 'thank', 'thx', 'thanx', 'ty'])) {
    return [{ type: 'thanks' }];
  }

  // cleanup temp files
  if (
    /\b(clean|cleanup|clear|delete|remove|free)\b.*\b(temp|temporary|junk|cache)\b/.test(cleaned) ||
    (hasAny(tokens, ['clean', 'cleanup', 'clear']) && hasAny(tokens, ['temp', 'temporary']))
  ) {
    return [{ type: 'cleanup_temp' }];
  }

  // power commands
  if (hasWord(tokens, 'shutdown', true)) return [{ type: 'power', command: 'shutdown' }];
  if (hasWord(tokens, 'restart', true) || hasWord(tokens, 'reboot', true)) {
    return [{ type: 'power', command: 'restart' }];
  }
  if (hasWord(tokens, 'lock')) return [{ type: 'power', command: 'lock' }];
  if (hasAny(tokens, ['sleep', 'suspend', 'standby'])) {
    return [{ type: 'power', command: 'sleep' }];
  }

  // apps (open or close)
  const apps = findApps(text, tokens);
  const hasOpenVerb = tokens.some((w) => OPEN_VERBS.has(w));
  const hasCloseVerb = tokens.some((w) => CLOSE_VERBS.has(w));

  if (hasCloseVerb && apps.length > 0) {
    return apps.map((app) => ({ type: 'close_app', app }) as Intent);
  }

  if (apps.length > 0) {
    return apps.map((app) => ({ type: 'open_app', app }) as Intent);
  }

  // system telemetry
  if (hasAny(tokens, ['temperature', 'temp', 'heat', 'thermal'])) {
    return [{ type: 'temperature' }];
  }
  if (hasAny(tokens, ['cpu', 'processor', 'load'])) {
    return [{ type: 'cpu' }];
  }
  if (hasAny(tokens, ['ram', 'memory'])) {
    return [{ type: 'memory' }];
  }
  if (hasWord(tokens, 'battery', true) || hasAny(tokens, ['charge', 'charging', 'charged'])) {
    return [{ type: 'battery' }];
  }
  if (hasAny(tokens, ['connected', 'connection', 'online', 'paired', 'reachable', 'ping'])) {
    return [{ type: 'connection' }];
  }
  if (hasAny(tokens, ['info', 'information', 'status', 'details', 'specs', 'device', 'os', 'overview', 'summary'])) {
    return [{ type: 'system_info' }];
  }

  // "open <something we don't know>"
  if (hasOpenVerb) {
    const name = tokens.filter((w) => !IGNORE_FOR_UNKNOWN.has(w)).join(' ');
    return name ? [{ type: 'unknown_app', name }] : [{ type: 'need_app' }];
  }

  return [{ type: 'unknown', text: rawClause }];
}
