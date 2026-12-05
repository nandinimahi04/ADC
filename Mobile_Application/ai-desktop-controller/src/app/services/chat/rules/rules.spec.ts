import { parseMessage } from '../../chat-rules';

/**
 * Domain rule modules, through the public parser: positive, typo,
 * negative and ambiguous phrases for every Phase 1 domain.
 */
describe('chat domain rules', () => {
  const one = (text: string) => {
    const intents = parseMessage(text);
    expect(intents.length).withContext(text).toBe(1);
    return intents[0];
  };

  describe('browser controls', () => {
    const cases: [string, unknown][] = [
      ['new tab', { type: 'browser', action: 'new_tab' }],
      ['open a new tab', { type: 'browser', action: 'new_tab' }],
      ['close tab', { type: 'browser', action: 'close_tab' }],
      ['close this tab please', { type: 'browser', action: 'close_tab' }],
      ['next tab', { type: 'browser', action: 'next_tab' }],
      ['now switch tabs', { type: 'browser', action: 'next_tab' }],
      ['previous tab', { type: 'browser', action: 'previous_tab' }],
      ['go to tab 3', { type: 'browser', action: 'go_to_tab', tab: 3 }],
      ['switch to the second tab', { type: 'browser', action: 'go_to_tab', tab: 2 }],
      ['tab 5', { type: 'browser', action: 'go_to_tab', tab: 5 }],
      ['last tab', { type: 'browser', action: 'last_tab' }],
      ['refresh', { type: 'browser', action: 'refresh' }],
      ['reload the page', { type: 'browser', action: 'refresh' }],
      ['refrsh', { type: 'browser', action: 'refresh' }],
      ['go back', { type: 'browser', action: 'back' }],
      ['go forward', { type: 'browser', action: 'forward' }],
      ['refresh in chrome', { type: 'browser', action: 'refresh' }]
    ];
    for (const [text, expected] of cases) {
      it(`"${text}"`, () => expect(one(text)).toEqual(expected as never));
    }

    it('keeps tab numbers outside 1-8 for the engine to reject', () => {
      expect(one('go to tab 12')).toEqual({ type: 'browser', action: 'go_to_tab', tab: 12 });
    });

    it('does not treat unrelated text as browser commands', () => {
      expect(one('table of contents').type).not.toBe('browser');
      expect(one('go to the shop').type).not.toBe('browser');
    });

    it('chains with other commands', () => {
      expect(parseMessage('open chrome and new tab')).toEqual([
        { type: 'open_app', app: 'chrome' },
        { type: 'browser', action: 'new_tab' }
      ]);
    });
  });

  describe('application aliases', () => {
    const cases: [string, string][] = [
      ['open google', 'chrome'],
      ['launch microsoft browser', 'edge'],
      ['open fire fox', 'firefox'],
      ['start visual studio', 'vscode'],
      ['open calci', 'calculator'],
      ['open text editor', 'notepad'],
      ['open calculater', 'calculator'],
      ['opne frefox', 'firefox']
    ];
    for (const [text, app] of cases) {
      it(`"${text}" -> ${app}`, () => expect(one(text)).toEqual({ type: 'open_app', app } as never));
    }

    it('unknown apps are reported, not guessed', () => {
      expect(one('open photoshop')).toEqual({ type: 'unknown_app', name: 'photoshop' });
    });
  });

  describe('laptop queries', () => {
    it('allowed folders', () => {
      for (const text of ['which folders can you access', 'show allowed folders', 'what folders do you have access to', 'accessible directories']) {
        expect(one(text)).withContext(text).toEqual({ type: 'allowed_roots' });
      }
    });

    it('device information', () => {
      for (const text of ['which laptop am I connected to', 'what pc am i paired to', 'connected device info', 'device info']) {
        expect(one(text)).withContext(text).toEqual({ type: 'device_info' });
      }
    });

    it('read-only settings', () => {
      for (const text of ['show agent settings', 'desktop settings', 'show settings', 'what are the agent settings']) {
        expect(one(text)).withContext(text).toEqual({ type: 'show_settings' });
      }
    });

    it('system information still works', () => {
      expect(one('system info')).toEqual({ type: 'system_info' });
      expect(one('battery')).toEqual({ type: 'battery' });
    });
  });

  describe('follow-ups and references', () => {
    it('pronouns', () => {
      expect(one('close it')).toEqual({ type: 'ref', action: 'close', target: { kind: 'it' } });
      expect(one('open it')).toEqual({ type: 'ref', action: 'open', target: { kind: 'it' } });
      expect(one('delete it')).toEqual({ type: 'ref', action: 'delete', target: { kind: 'it' } });
      expect(one('remove that')).toEqual({ type: 'ref', action: 'delete', target: { kind: 'it' } });
      expect(one('rename it to notes.txt')).toEqual({ type: 'ref', action: 'rename', target: { kind: 'it' }, newName: 'notes.txt' });
      expect(one("what's in it")).toEqual({ type: 'ref', action: 'list', target: { kind: 'it' } });
    });

    it('that folder / that file', () => {
      expect(one('open that folder')).toEqual({ type: 'ref', action: 'open', target: { kind: 'folder' } });
      expect(one('delete that file')).toEqual({ type: 'ref', action: 'delete', target: { kind: 'file' } });
      expect(one('rename that folder to Archive')).toEqual({ type: 'ref', action: 'rename', target: { kind: 'folder' }, newName: 'Archive' });
    });

    it('numbered items', () => {
      expect(one('open 2')).toEqual({ type: 'ref', action: 'open', target: { kind: 'index', index: 2 } });
      expect(one('open the second one')).toEqual({ type: 'ref', action: 'open', target: { kind: 'index', index: 2 } });
      expect(one('delete number 3')).toEqual({ type: 'ref', action: 'delete', target: { kind: 'index', index: 3 } });
      expect(one('dlete the 3rd one')).toEqual({ type: 'ref', action: 'delete', target: { kind: 'index', index: 3 } });
      expect(one('rename 1 to final.docx')).toEqual({ type: 'ref', action: 'rename', target: { kind: 'index', index: 1 }, newName: 'final.docx' });
    });

    it('parent folder and new folder here', () => {
      expect(one('go up')).toEqual({ type: 'ref', action: 'list', target: { kind: 'parent' } });
      expect(one('parent folder')).toEqual({ type: 'ref', action: 'list', target: { kind: 'parent' } });
      expect(one('create folder Invoices')).toEqual({ type: 'ref', action: 'create_folder', target: { kind: 'folder' }, name: 'Invoices' });
      expect(one('make a folder called 2024 in it')).toEqual({ type: 'ref', action: 'create_folder', target: { kind: 'folder' }, name: '2024' });
    });

    it('explicit paths keep the original parser', () => {
      expect(one('create folder Docs in C:\\temp')).toEqual({ type: 'create_folder', name: 'Docs', path: 'C:\\temp' });
      expect(one('delete file C:\\temp\\a.txt')).toEqual({ type: 'delete_item', path: 'C:\\temp\\a.txt' });
      expect(one('open file C:\\temp\\notes.txt')).toEqual({ type: 'open_file', path: 'C:\\temp\\notes.txt' });
    });
  });

  describe('file names and known folders', () => {
    it('file names with an extension', () => {
      expect(one('open report.pdf')).toEqual({ type: 'ref', action: 'open', target: { kind: 'name', name: 'report.pdf' } });
      expect(one('delete "old notes.txt"')).toEqual({ type: 'ref', action: 'delete', target: { kind: 'name', name: 'old notes.txt' } });
      expect(one('close Budget.xlsx')).toEqual({ type: 'ref', action: 'close', target: { kind: 'name', name: 'Budget.xlsx' } });
      expect(one('rename draft.docx to final.docx')).toEqual({ type: 'ref', action: 'rename', target: { kind: 'name', name: 'draft.docx' }, newName: 'final.docx' });
    });

    it('names without an extension need the word file or folder', () => {
      expect(one('open folder Invoices')).toEqual({ type: 'ref', action: 'open', target: { kind: 'name', name: 'Invoices' } });
      expect(one('open file report')).toEqual({ type: 'ref', action: 'open', target: { kind: 'name', name: 'report' } });
    });

    it('known folders', () => {
      expect(one('list downloads')).toEqual({ type: 'ref', action: 'list', target: { kind: 'root', name: 'Downloads' } });
      expect(one("what's in my documents")).toEqual({ type: 'ref', action: 'list', target: { kind: 'root', name: 'Documents' } });
      expect(one('open my desktop folder')).toEqual({ type: 'ref', action: 'list', target: { kind: 'root', name: 'Desktop' } });
    });

    it('"show desktop" stays the Win+D shortcut', () => {
      expect(one('show desktop')).toEqual({ type: 'key_combo', keys: ['win', 'd'], label: 'Win + D' });
    });

    it('web addresses and apps are not file names', () => {
      expect(one('open google.com').type).not.toBe('ref');
      expect(one('open chrome')).toEqual({ type: 'open_app', app: 'chrome' });
    });
  });

  describe('negative cases stay unknown (local AI fallback)', () => {
    for (const text of ['wipe everything with a terminal script', 'how healthy is my machine feeling', 'delete everything', 'open sesame now']) {
      it(`"${text}"`, () => {
        const intent = one(text);
        expect(['unknown', 'unknown_app']).withContext(text).toContain(intent.type);
      });
    }
  });
});
