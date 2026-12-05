/**
 * Clipboard. Only explicit requests count: the word "clipboard" (or "what
 * did I copy") must be there. Plain "copy" / "paste" stay keyboard shortcuts.
 * Both commands ask for confirmation and get a server-issued token.
 */

import type { Intent } from '../../chat-rules';
import { fixTypos, phrase } from './text';

const WHERE = '(?:\\s+(?:on|from|of)\\s+(?:my\\s+|the\\s+)?(?:laptop|pc|computer|desktop))?';

export function parseClipboardCommand(raw: string): Intent[] | null {
  const text = fixTypos(phrase(raw), ['clipboard']);
  if (!text.includes('clipboard') && !/^what\s+did\s+i\s+(?:just\s+)?copy/.test(text)) return null;

  if (new RegExp(`^(?:clear|empty|wipe|erase|reset)\\s+(?:the\\s+|my\\s+)?(?:laptop\\s+|pc\\s+|computer\\s+)?clipboard${WHERE}$`).test(text)) {
    return [{ type: 'clipboard_clear' }];
  }

  if (
    new RegExp(
      `^(?:read|show|get|check|view|display|see|tell\\s+me|give\\s+me|send\\s+me)\\s+(?:me\\s+)?(?:whats\\s+(?:on|in)\\s+)?` +
      `(?:the\\s+|my\\s+)?(?:laptop\\s+|pc\\s+|computer\\s+)?clipboard(?:\\s+(?:text|contents?))?${WHERE}$`
    ).test(text) ||
    new RegExp(`^(?:whats|what\\s+is|what\\s+s)\\s+(?:on|in)\\s+(?:the\\s+|my\\s+)?(?:laptop\\s+|pc\\s+|computer\\s+)?clipboard${WHERE}$`).test(text) ||
    /^clipboard\s+(?:text|contents?)$/.test(text) ||
    /^what\s+did\s+i\s+(?:just\s+)?copy(?:\s+on\s+(?:my\s+|the\s+)?(?:laptop|pc|computer))?$/.test(text)
  ) {
    return [{ type: 'clipboard_read' }];
  }
  return null;
}
