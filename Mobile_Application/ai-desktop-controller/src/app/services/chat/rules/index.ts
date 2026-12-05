/**
 * Domain rule modules, asked before the original rules in chat-rules.ts.
 * Each returns null when the clause is not for it, so everything they do
 * not recognise falls through to the existing parser unchanged.
 */

import type { AppName, Intent } from '../../chat-rules';
import { parseAppsCommand } from './apps.rules';
import { parseBrowserCommand } from './browser.rules';
import { parseClipboardCommand } from './clipboard.rules';
import { parseContextCommand } from './context.rules';
import { parseFileNameCommand, parseFileTransferCommand } from './file.rules';
import { parseSystemQuery } from './system.rules';
import { parseWebCommand } from './web.rules';

/** Helpers from chat-rules.ts, passed in to avoid a circular import. */
export interface RuleHelpers {
  appForName: (name: string) => AppName | null;
}

const NO_HELPERS: RuleHelpers = { appForName: () => null };

type DomainParser = (clause: string, helpers: RuleHelpers) => Intent[] | null;

const DOMAIN_PARSERS: ReadonlyArray<DomainParser> = [
  parseBrowserCommand,
  parseSystemQuery,
  parseClipboardCommand,
  parseFileTransferCommand,
  parseWebCommand,
  parseAppsCommand,
  parseContextCommand,
  parseFileNameCommand
];

export function parseDomainRules(clause: string, helpers: RuleHelpers = NO_HELPERS): Intent[] | null {
  for (const parse of DOMAIN_PARSERS) {
    const intents = parse(clause, helpers);
    if (intents && intents.length > 0) {
      return intents;
    }
  }
  return null;
}
