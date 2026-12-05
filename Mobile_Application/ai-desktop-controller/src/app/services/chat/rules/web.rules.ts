/**
 * Websites and web searches on the laptop's browser.
 *
 * "open youtube.com", "go to github.com/openai in edge", "visit wikipedia",
 * "search the web for cheap flights", "google weather in Hyderabad",
 * "search youtube for lofi music".
 *
 * The phone only recognises the request. The laptop validates every
 * address again (http/https only, no local addresses, no passwords in it)
 * and builds search addresses from fixed templates.
 */

import type { Intent, SearchEngine, WebBrowser } from '../../chat-rules';
import { fixTypos, phrase, stripQuotes, tidy } from './text';

const TLDS =
  'com|org|net|in|io|co|gov|edu|dev|app|ai|uk|us|info|me|tv|biz|xyz|tech|site|online|store|blog|news|' +
  'ca|au|de|fr|jp|eu|nl|ch|se|no|nz|sg|za|cloud|page|live|gg|ly|so|to';

/** Looks like a web address: a scheme, "www.", a known top-level domain, or an IPv4 address. */
export const URL_LIKE = new RegExp(
  `^(?:https?:\\/\\/\\S+|www\\.[^\\s/]+\\.[^\\s]+|[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})(?::\\d{1,5})?(?:[/?#]\\S*)?` +
  `|\\d{1,3}(?:\\.\\d{1,3}){3}(?::\\d{1,5})?(?:[/?#]\\S*)?)$`,
  'i'
);

/** Well-known sites people name without ".com". */
const SITES: Record<string, string> = {
  youtube: 'https://www.youtube.com',
  gmail: 'https://mail.google.com',
  'google mail': 'https://mail.google.com',
  'google drive': 'https://drive.google.com',
  'google maps': 'https://maps.google.com',
  github: 'https://github.com',
  wikipedia: 'https://www.wikipedia.org',
  facebook: 'https://www.facebook.com',
  instagram: 'https://www.instagram.com',
  linkedin: 'https://www.linkedin.com',
  twitter: 'https://x.com',
  reddit: 'https://www.reddit.com',
  amazon: 'https://www.amazon.in',
  netflix: 'https://www.netflix.com',
  'whatsapp web': 'https://web.whatsapp.com',
  whatsapp: 'https://web.whatsapp.com',
  outlook: 'https://outlook.live.com',
  'stack overflow': 'https://stackoverflow.com',
  stackoverflow: 'https://stackoverflow.com'
};

/** Sites with their own search page. */
const SITE_SEARCH: Record<string, string> = {
  youtube: 'https://www.youtube.com/results?search_query=',
  wikipedia: 'https://en.wikipedia.org/w/index.php?search=',
  amazon: 'https://www.amazon.in/s?k=',
  github: 'https://github.com/search?q='
};

const BROWSER_WORDS: Record<string, WebBrowser> = {
  chrome: 'chrome', 'google chrome': 'chrome',
  edge: 'edge', 'microsoft edge': 'edge',
  firefox: 'firefox', 'mozilla firefox': 'firefox'
};
const ENGINE_WORDS: Record<string, SearchEngine> = {
  google: 'google', bing: 'bing', duckduckgo: 'duckduckgo', 'duck duck go': 'duckduckgo', ddg: 'duckduckgo'
};

const BROWSER_SUFFIX = /\s+(?:in|on|with|using)\s+(?:the\s+)?(google chrome|microsoft edge|mozilla firefox|chrome|edge|firefox)(?:\s+browser)?$/i;
const OPEN_VERB = /^(?:open(?:\s+up)?|go\s+to|goto|visit|browse(?:\s+to)?|navigate\s+to|load|launch|take\s+me\s+to|pull\s+up|show\s+me)\s+/i;

function splitBrowser(text: string): { rest: string; browser?: WebBrowser } {
  const match = text.match(BROWSER_SUFFIX);
  if (!match) return { rest: text };
  return { rest: text.slice(0, match.index).trim(), browser: BROWSER_WORDS[match[1].toLowerCase()] };
}

function website(url: string, browser?: WebBrowser): Intent[] {
  return [browser ? { type: 'open_website', url, browser } : { type: 'open_website', url }];
}

function search(query: string, engine?: SearchEngine, browser?: WebBrowser): Intent[] | null {
  const cleaned = stripQuotes(query).replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const intent: Intent = { type: 'web_search', query: cleaned };
  if (engine) intent.engine = engine;
  if (browser) intent.browser = browser;
  return [intent];
}

export function parseWebCommand(raw: string): Intent[] | null {
  const tidied = tidy(raw);
  if (!tidied) return null;
  const { rest, browser } = splitBrowser(tidied);

  // ---- open a website ------------------------------------------------------
  const open = rest.match(OPEN_VERB);
  if (open) {
    let target = rest.slice(open[0].length).trim().replace(/^(?:the\s+)?(?:website|site|web\s*page|page|url|link)\s+/i, '');
    target = stripQuotes(target).replace(/\s+(?:website|site|web\s*site)$/i, '').trim();
    if (URL_LIKE.test(target)) {
      return website(target, browser);
    }
    // "open google" stays "open Chrome" (an app alias); "go to / visit google" means the site.
    const goingSomewhere = !/^(?:open|launch|load|pull\s+up|show\s+me)\b/i.test(open[0]);
    const site = SITES[target.toLowerCase()] ?? (goingSomewhere && /^google$/i.test(target) ? 'https://www.google.com' : undefined);
    if (site) {
      return website(site, browser);
    }
    return null;
  }

  // ---- web search --------------------------------------------------------------
  const lower = fixTypos(phrase(rest), ['search']);

  // "search youtube for lofi", "search on wikipedia for Alan Turing"
  const siteSearch = lower.match(/^(?:search|look\s+up|find)\s+(?:on\s+|in\s+)?(youtube|wikipedia|amazon|github)\s+for\s+(.+)$/);
  if (siteSearch) {
    const query = keepCase(rest, siteSearch[2]);
    return website(SITE_SEARCH[siteSearch[1]] + encodeURIComponent(query), browser);
  }

  // "search the web for X", "search google for X", "search online X", "bing X"
  const engineSearch = lower.match(
    /^(?:search|look\s+up|lookup)\s+(?:on\s+|in\s+)?(?:the\s+)?(web|internet|online|net|google|bing|duckduckgo|duck\s+duck\s+go|ddg)\s+(?:for\s+)?(.+)$/
  );
  if (engineSearch) {
    const engine = ENGINE_WORDS[engineSearch[1].replace(/\s+/g, ' ')];
    return search(keepCase(rest, engineSearch[2]), engine, browser);
  }

  const verbSearch = lower.match(/^(google|bing)\s+(?:for\s+)?(.+)$/);
  if (verbSearch && !/^(?:chrome|browser|mail|drive|maps)$/.test(verbSearch[2])) {
    return search(keepCase(rest, verbSearch[2]), ENGINE_WORDS[verbSearch[1]], browser);
  }

  // "search for X [on google]", "look up X"
  const plain = lower.match(/^(?:search|look\s+up|lookup)\s+(?:for\s+)?(.+?)(?:\s+(?:on|in|using)\s+(?:the\s+)?(google|bing|duckduckgo|web|internet))?$/);
  if (plain) {
    const engineWord = plain[2];
    const engine = engineWord && ENGINE_WORDS[engineWord] ? ENGINE_WORDS[engineWord] : undefined;
    return search(keepCase(rest, plain[1]), engine, browser);
  }
  return null;
}

/** The user's own casing of a lower-cased piece of their message (search text keeps its case). */
function keepCase(original: string, lowerPiece: string): string {
  const index = original.toLowerCase().lastIndexOf(lowerPiece);
  return index < 0 ? lowerPiece : original.slice(index, index + lowerPiece.length);
}
