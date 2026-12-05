/**
 * Browser controls. Each one is a fixed keyboard shortcut sent to the
 * window in front (POST /input/keyboard/*). No URLs or page content are
 * involved here.
 */

import type { BrowserAction, Intent } from '../../chat-rules';
import { fixTypos, phrase } from './text';

export interface BrowserShortcut {
  keys: string[];
  label: string;
}

/** The only shortcuts browser commands may send. Tab numbers 1-8 use Ctrl+1..8. */
export function browserShortcut(action: BrowserAction, tab?: number): BrowserShortcut | null {
  switch (action) {
    case 'new_tab': return { keys: ['ctrl', 't'], label: 'New tab' };
    case 'close_tab': return { keys: ['ctrl', 'w'], label: 'Close tab' };
    case 'next_tab': return { keys: ['ctrl', 'tab'], label: 'Next tab' };
    case 'previous_tab': return { keys: ['ctrl', 'shift', 'tab'], label: 'Previous tab' };
    case 'last_tab': return { keys: ['ctrl', '9'], label: 'Last tab' };
    case 'go_to_tab':
      return Number.isInteger(tab) && tab! >= 1 && tab! <= 8
        ? { keys: ['ctrl', String(tab)], label: `Tab ${tab}` }
        : null;
    case 'refresh': return { keys: ['f5'], label: 'Refresh' };
    case 'back': return { keys: ['alt', 'left'], label: 'Back' };
    case 'forward': return { keys: ['alt', 'right'], label: 'Forward' };
    default: return null;
  }
}

const KEYWORDS = ['refresh', 'reload', 'forward', 'previous', 'switch', 'browser'];
const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10
};
const IN_BROWSER = /\s+(?:in|on)\s+(?:the\s+)?(?:browser|chrome|edge|firefox|web\s*browser)$/;

function tabNumber(token: string): number | null {
  const cleaned = token.replace(/(st|nd|rd|th)$/, '');
  if (/^\d{1,2}$/.test(cleaned)) return Number(cleaned);
  return ORDINALS[token] ?? null;
}

export function parseBrowserCommand(raw: string): Intent[] | null {
  const text = fixTypos(phrase(raw), KEYWORDS).replace(IN_BROWSER, '').replace(/^the\s+/, '');
  if (!text) return null;
  const browser = (action: BrowserAction, tab?: number): Intent[] =>
    [tab === undefined ? { type: 'browser', action } : { type: 'browser', action, tab }];

  if (/^(?:open\s+|add\s+|create\s+|start\s+)?(?:a\s+)?new\s+(?:browser\s+)?tab$/.test(text)) return browser('new_tab');
  if (/^(?:close|shut|exit)\s+(?:the\s+|this\s+|current\s+|that\s+)?(?:browser\s+)?tab$/.test(text)) return browser('close_tab');

  if (/^(?:(?:go|switch|move|jump)\s+to\s+)?(?:the\s+)?last\s+tab$/.test(text)) return browser('last_tab');
  if (
    /^(?:(?:go|switch|move|jump)\s+to\s+)?(?:the\s+)?(?:next|following)\s+tab$/.test(text) ||
    /^(?:switch|change|cycle)\s+(?:the\s+)?tabs?$/.test(text) ||
    /^tab\s+(?:right|forward)$/.test(text)
  ) {
    return browser('next_tab');
  }
  if (
    /^(?:(?:go|switch|move|jump)\s+(?:back\s+)?to\s+)?(?:the\s+)?(?:previous|prev|prior)\s+tab$/.test(text) ||
    /^tab\s+(?:left|back)$/.test(text)
  ) {
    return browser('previous_tab');
  }

  const numbered =
    text.match(/^(?:(?:go|switch|move|jump)\s+to\s+|open\s+|show\s+|select\s+)?(?:the\s+)?tab\s+(?:number\s+|no\.?\s*|#)?(\d{1,2}|[a-z]+)$/) ||
    text.match(/^(?:(?:go|switch|move|jump)\s+to\s+|open\s+|show\s+|select\s+)?(?:the\s+)?(\d{1,2}(?:st|nd|rd|th)|[a-z]+)\s+tab$/);
  if (numbered) {
    const number = tabNumber(numbered[1]);
    if (number !== null) return browser('go_to_tab', number);
  }

  if (/^(?:refresh|reload)(?:\s+(?:the\s+|this\s+)?(?:page|tab|website|site|browser|webpage))?$/.test(text)) return browser('refresh');
  if (/^(?:go\s+back|back|navigate\s+back|go\s+back\s+a\s+page|previous\s+page|page\s+back|go\s+to\s+(?:the\s+)?previous\s+page)$/.test(text)) {
    return browser('back');
  }
  if (/^(?:go\s+forward|forward|navigate\s+forward|go\s+forward\s+a\s+page|next\s+page|page\s+forward)$/.test(text)) {
    return browser('forward');
  }
  return null;
}
