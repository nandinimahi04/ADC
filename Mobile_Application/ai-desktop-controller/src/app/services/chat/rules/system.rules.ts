/** Read-only questions about the laptop: allowed folders, device and settings. */

import type { Intent } from '../../chat-rules';
import { phrase } from './text';

export function parseSystemQuery(raw: string): Intent[] | null {
  const text = phrase(raw);
  if (!text) return null;

  if (
    /\b(?:allowed|accessible|permitted|shared)\s+(?:folders?|directories|dirs|locations|paths)\b/.test(text) ||
    /^(?:which|what)\s+(?:folders?|directories|locations)\s+(?:can|do)\s+(?:you|i)\s+(?:access|use|see|open|have\s+access\s+to)/.test(text) ||
    /^where\s+can\s+you\s+(?:access|look|see)/.test(text)
  ) {
    return [{ type: 'allowed_roots' }];
  }

  if (
    /^(?:which|what)\s+(?:pc|laptop|computer|device|machine)\s+(?:am\s+i|is\s+this|are\s+we)\s+(?:connected|paired|linked)(?:\s+to)?$/.test(text) ||
    /^(?:connected|paired)\s+(?:device|pc|laptop|computer)(?:\s+(?:info|information|details))?$/.test(text) ||
    /^(?:device|pairing)\s+(?:info|information|details)$/.test(text) ||
    /^(?:who|what)\s+am\s+i\s+(?:connected|paired)\s+(?:to|with)$/.test(text)
  ) {
    return [{ type: 'device_info' }];
  }

  if (
    /^(?:show|view|display|get|check|see|open|list)?\s*(?:me\s+)?(?:the\s+)?(?:agent|desktop|desktop\s+agent|pc|laptop)\s+(?:settings|config|configuration|preferences)$/.test(text) ||
    /^(?:what\s+are\s+)?(?:the\s+)?(?:agent|desktop)\s+settings$/.test(text) ||
    /^(?:show|view|display|get|check)\s+settings$/.test(text)
  ) {
    return [{ type: 'show_settings' }];
  }

  return null;
}
