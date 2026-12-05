/**
 * Running applications: "what apps are open", "switch to chrome",
 * "bring VS Code to the front", "go back to notepad".
 *
 * "switch to <name>" also accepts an app the user saw in the running list
 * (by its process name, e.g. "switch to spotify"). "go to" / "jump to" only
 * accept the known apps, so "go to sleep" or "go to downloads" keep their
 * own meaning. The laptop checks the name again before using it.
 */

import type { Intent } from '../../chat-rules';
import type { RuleHelpers } from './index';
import { ROOT_WORDS } from './file.rules';
import { phrase } from './text';

const PROCESS_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const NOT_APPS = new Set(['sleep', 'bed', 'desktop', 'home', 'tab', 'tabs', 'it', 'that', 'this', 'there', 'top', 'bottom', 'start']);

export function parseAppsCommand(raw: string, helpers: RuleHelpers): Intent[] | null {
  const text = phrase(raw);
  if (!text) return null;

  if (
    /^(?:list|show|display|get|which|what)\s+(?:me\s+)?(?:all\s+)?(?:the\s+|my\s+)?(?:open|opened|running|active)\s+(?:apps|applications|programs|windows)(?:\s+on\s+(?:my\s+|the\s+)?(?:pc|laptop|computer))?$/.test(text) ||
    /^(?:which|what)\s+(?:apps|applications|programs|windows)\s+(?:are\s+)?(?:open|opened|running|active)(?:\s+(?:now|right\s+now))?(?:\s+on\s+(?:my\s+|the\s+)?(?:pc|laptop|computer))?$/.test(text) ||
    /^(?:whats|what\s+is|what\s+s)\s+(?:open|running)(?:\s+(?:now|right\s+now))?(?:\s+on\s+(?:my\s+|the\s+)?(?:pc|laptop|computer))?$/.test(text) ||
    /^(?:running|open)\s+(?:apps|applications|programs|windows)$/.test(text)
  ) {
    return [{ type: 'list_apps' }];
  }

  const switchTo = text.match(/^(?:switch|change|flip|alt\s+tab)\s+(?:back\s+)?to\s+(?:the\s+)?(.+?)(?:\s+(?:app|application|window))?$/);
  const goTo = text.match(/^(?:go|jump|move)\s+(?:back\s+)?to\s+(?:the\s+)?(.+?)(?:\s+(?:app|application|window))?$/);
  const bring = text.match(/^(?:bring|show|put)\s+(?:the\s+)?(.+?)\s+(?:to\s+(?:the\s+)?front|in\s+front|forward|up\s+front)$/);
  const focus = text.match(/^focus\s+(?:on\s+)?(?:the\s+)?(.+?)(?:\s+(?:app|application|window))?$/);

  const name = (switchTo ?? goTo ?? bring ?? focus)?.[1]?.trim();
  if (!name || NOT_APPS.has(name) || ROOT_WORDS[name]) return null;

  const app = helpers.appForName(name);
  if (app) {
    return [{ type: 'switch_app', app }];
  }
  // Unknown names only with "switch to" (the clearest wording), one word, process-name characters.
  if (switchTo && PROCESS_NAME.test(name)) {
    return [{ type: 'switch_app', app: name }];
  }
  return null;
}
