import { parseMessage } from '../../chat-rules';

/**
 * Phase 2 phrases through the public parser: websites and web search,
 * open apps and switching, file search / copy / move, clipboard.
 * Positive, typo, negative and ambiguous cases.
 */
describe('chat Phase 2 rules', () => {
  const one = (text: string) => {
    const intents = parseMessage(text);
    expect(intents.length).withContext(`${text} -> ${JSON.stringify(intents)}`).toBe(1);
    return intents[0];
  };

  describe('websites', () => {
    const cases: [string, unknown][] = [
      ['open youtube.com', { type: 'open_website', url: 'youtube.com' }],
      ['go to github.com/openai', { type: 'open_website', url: 'github.com/openai' }],
      ['visit https://example.org/docs?a=1&b=2', { type: 'open_website', url: 'https://example.org/docs?a=1&b=2' }],
      ['open www.bbc.co.uk in edge', { type: 'open_website', url: 'www.bbc.co.uk', browser: 'edge' }],
      ['open the website wikipedia.org on firefox', { type: 'open_website', url: 'wikipedia.org', browser: 'firefox' }],
      ['open youtube', { type: 'open_website', url: 'https://www.youtube.com' }],
      ['go to gmail', { type: 'open_website', url: 'https://mail.google.com' }],
      ['go to google', { type: 'open_website', url: 'https://www.google.com' }],
      ['navigate to 192.168.1.1', { type: 'open_website', url: '192.168.1.1' }]
    ];
    for (const [text, expected] of cases) {
      it(`"${text}"`, () => expect(one(text)).toEqual(expected as never));
    }

    it('"open google" stays the Chrome app; files and apps are not websites', () => {
      expect(one('open google')).toEqual({ type: 'open_app', app: 'chrome' });
      expect(one('open chrome')).toEqual({ type: 'open_app', app: 'chrome' });
      expect(one('open report.pdf').type).toBe('ref');
    });

    it('opening a site chains with other commands', () => {
      expect(parseMessage('open chrome and go to youtube.com')).toEqual([
        { type: 'open_app', app: 'chrome' },
        { type: 'open_website', url: 'youtube.com' }
      ]);
    });
  });

  describe('web search', () => {
    const cases: [string, unknown][] = [
      ['search the web for cheap flights', { type: 'web_search', query: 'cheap flights' }],
      ['search google for Weather in Hyderabad', { type: 'web_search', query: 'Weather in Hyderabad', engine: 'google' }],
      ['google best pizza near me', { type: 'web_search', query: 'best pizza near me', engine: 'google' }],
      ['bing salt and pepper', { type: 'web_search', query: 'salt and pepper', engine: 'bing' }],
      ['search for salt and pepper', { type: 'web_search', query: 'salt and pepper' }],
      ['look up Alan Turing', { type: 'web_search', query: 'Alan Turing' }],
      ['serch for angular signals', { type: 'web_search', query: 'angular signals' }],
      ['search for cats on duckduckgo', { type: 'web_search', query: 'cats', engine: 'duckduckgo' }],
      ['search online for train times in edge', { type: 'web_search', query: 'train times', browser: 'edge' }]
    ];
    for (const [text, expected] of cases) {
      it(`"${text}"`, () => expect(one(text)).toEqual(expected as never));
    }

    it('site searches build that site\'s search address', () => {
      expect(one('search youtube for lofi music')).toEqual({
        type: 'open_website', url: 'https://www.youtube.com/results?search_query=lofi%20music'
      });
    });

    it('"open chrome and search for X" is two steps', () => {
      expect(parseMessage('open chrome and search for rust and go')).toEqual([
        { type: 'open_app', app: 'chrome' },
        { type: 'web_search', query: 'rust and go' }
      ]);
    });

    it('"google chrome" is still the app', () => {
      expect(one('google chrome')).toEqual({ type: 'open_app', app: 'chrome' });
    });
  });

  describe('open applications', () => {
    it('list', () => {
      for (const text of ['what apps are open', 'list running apps', 'show open windows', 'which programs are running', "what's running on my laptop"]) {
        expect(one(text)).withContext(text).toEqual({ type: 'list_apps' });
      }
    });

    it('switch to a known app', () => {
      expect(one('switch to chrome')).toEqual({ type: 'switch_app', app: 'chrome' });
      expect(one('go back to notepad')).toEqual({ type: 'switch_app', app: 'notepad' });
      expect(one('bring vs code to the front')).toEqual({ type: 'switch_app', app: 'vscode' });
      expect(one('focus on microsoft edge')).toEqual({ type: 'switch_app', app: 'edge' });
    });

    it('"switch to" also accepts a process name from the running list', () => {
      expect(one('switch to spotify')).toEqual({ type: 'switch_app', app: 'spotify' });
    });

    it('does not take over other meanings', () => {
      expect(one('go to tab 2')).toEqual({ type: 'browser', action: 'go_to_tab', tab: 2 });
      expect(one('switch to the next tab')).toEqual({ type: 'browser', action: 'next_tab' });
      expect(one('go to sleep')).toEqual({ type: 'power', command: 'sleep' });
      expect(one('go to downloads')).toEqual({ type: 'ref', action: 'list', target: { kind: 'root', name: 'Downloads' } });
      expect(one('go to spotify').type).not.toBe('switch_app');
      expect(one('switch to rm -rf now').type).not.toBe('switch_app');
    });
  });

  describe('file search', () => {
    const cases: [string, unknown][] = [
      ['find report.pdf', { type: 'search_files', query: 'report.pdf' }],
      ['find budget', { type: 'search_files', query: 'budget' }],
      ['where is invoice.xlsx', { type: 'search_files', query: 'invoice.xlsx' }],
      ['search for report.pdf', { type: 'search_files', query: 'report.pdf' }],
      ['find files named tax', { type: 'search_files', query: 'tax' }],
      ['search my files for holiday', { type: 'search_files', query: 'holiday' }],
      ['find report.pdf in C:\\Users\\me\\Work', { type: 'search_files', query: 'report.pdf', path: 'C:\\Users\\me\\Work' }],
      ['find budget in downloads', { type: 'ref', action: 'search', target: { kind: 'root', name: 'Downloads' }, query: 'budget' }],
      ['search my documents for tax', { type: 'ref', action: 'search', target: { kind: 'root', name: 'Documents' }, query: 'tax' }],
      ['find notes in that folder', { type: 'ref', action: 'search', target: { kind: 'folder' }, query: 'notes' }]
    ];
    for (const [text, expected] of cases) {
      it(`"${text}"`, () => expect(one(text)).toEqual(expected as never));
    }

    it('vague "find" phrases are not file searches', () => {
      expect(one('find hotels in paris').type).not.toBe('search_files');
      expect(one('search for cats').type).toBe('web_search');
    });
  });

  describe('copy and move', () => {
    it('full paths', () => {
      expect(one('copy C:\\a\\x.txt to C:\\b')).toEqual({ type: 'copy_item', path: 'C:\\a\\x.txt', destination: 'C:\\b' });
      expect(one('move C:\\a\\x.txt into D:\\Backup')).toEqual({ type: 'move_item', path: 'C:\\a\\x.txt', destination: 'D:\\Backup' });
    });

    it('follow-ups and names with a known folder', () => {
      expect(one('copy it to documents')).toEqual({ type: 'ref', action: 'copy', target: { kind: 'it' }, destination: { kind: 'root', name: 'Documents' } });
      expect(one('move number 2 to my desktop')).toEqual({ type: 'ref', action: 'move', target: { kind: 'index', index: 2 }, destination: { kind: 'root', name: 'Desktop' } });
      expect(one('move the second one to Downloads folder')).toEqual({ type: 'ref', action: 'move', target: { kind: 'index', index: 2 }, destination: { kind: 'root', name: 'Downloads' } });
      expect(one('copy report.pdf to C:\\Backup')).toEqual({ type: 'ref', action: 'copy', target: { kind: 'name', name: 'report.pdf' }, destination: { kind: 'path', path: 'C:\\Backup' } });
      expect(one('move that file to documents')).toEqual({ type: 'ref', action: 'move', target: { kind: 'file' }, destination: { kind: 'root', name: 'Documents' } });
    });

    it('keyboard and mouse commands keep their meaning', () => {
      expect(one('copy').type).toBe('key_combo');
      expect(one('move mouse to 500, 300')).toEqual(jasmine.objectContaining({ type: 'mouse_move', x: 500, y: 300 }) as never);
      expect(one('copy it to the moon').type).not.toBe('ref');
    });
  });

  describe('clipboard', () => {
    it('read only on explicit requests', () => {
      for (const text of ['show the clipboard', "what's on the clipboard", 'read my clipboard', 'get the laptop clipboard', 'what did I copy', 'clipbaord contents']) {
        expect(one(text)).withContext(text).toEqual({ type: 'clipboard_read' });
      }
    });

    it('clear', () => {
      for (const text of ['clear the clipboard', 'empty my clipboard', 'wipe clipboard on my laptop']) {
        expect(one(text)).withContext(text).toEqual({ type: 'clipboard_clear' });
      }
    });

    it('copy and paste stay keyboard shortcuts; vague mentions do nothing', () => {
      expect(one('paste').type).toBe('key_combo');
      expect(one('copy').type).toBe('key_combo');
      expect(one('clipboard').type).not.toBe('clipboard_read');
      expect(one('i like the clipboard feature').type).not.toBe('clipboard_read');
    });
  });
});
