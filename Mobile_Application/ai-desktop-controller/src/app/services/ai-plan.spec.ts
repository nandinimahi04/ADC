import { describeIntent, planNeedsConfirmation, planToIntents } from './ai-plan';

describe('ai-plan (phone-side AI plan validation)', () => {

  it('maps allowlisted steps 1:1 onto rule-based intents', () => {
    const intents = planToIntents([
      { tool: 'open_app', args: { app: 'notepad' }, risk: 'MEDIUM' },
      { tool: 'type_text', args: { text: 'Hello' } },
      { tool: 'key_combo', args: { keys: ['ctrl', 's'] } },
      { tool: 'mouse_move', args: { dx: 10 } },
      { tool: 'memory', args: {} },
      { tool: 'cpu' }
    ].slice(0, 5));
    expect(intents).toEqual([
      { type: 'open_app', app: 'notepad' },
      { type: 'type_text', text: 'Hello' },
      { type: 'key_combo', keys: ['ctrl', 's'] },
      { type: 'mouse_move', dx: 10, dy: undefined },
      { type: 'memory' }
    ]);
  });

  it('discards the whole plan if any step is not allowed', () => {
    const rejected: unknown[] = [
      [{ tool: 'open_app', args: { app: 'notepad' } }, { tool: 'run_command', args: { command: 'del C:\\' } }],
      [{ tool: 'open_app', args: { app: 'cmd.exe' } }],
      [{ tool: 'open_app', args: { app: 'notepad', extra: 1 } }],
      [{ tool: 'power', args: { command: 'format' } }],
      [{ tool: 'delete_item', args: { path: 'C:\\Users\\..\\Windows' } }],
      [{ tool: 'delete_item', args: { path: '\\\\server\\share\\x' } }],
      [{ tool: 'rename_item', args: { path: 'C:\\a.txt', newName: '..\\b.txt' } }],
      [{ tool: 'type_text', args: { text: 'x'.repeat(501) } }],
      [{ tool: 'type_text', args: { text: 'bell\u0007' } }],
      [{ tool: 'press_key', args: { key: 'ctrl+alt+del' } }],
      [{ tool: 'mouse_scroll', args: { direction: 'down', amount: 1000 } }],
      [{ tool: 'mouse_move', args: { x: 5 } }],
      [{ tool: 'disconnect' }],
      [{ tool: 'clear_logs' }],
      Array.from({ length: 6 }, () => ({ tool: 'cpu' })),
      'open notepad',
      null
    ];
    for (const steps of rejected) {
      expect(planToIntents(steps)).withContext(JSON.stringify(steps)).toBeNull();
    }
  });

  it('requires confirmation for anything that is not read-only', () => {
    expect(planNeedsConfirmation([{ type: 'memory' }, { type: 'list_drives' }])).toBeFalse();
    expect(planNeedsConfirmation([{ type: 'memory' }, { type: 'open_app', app: 'chrome' }])).toBeTrue();
    expect(planNeedsConfirmation([{ type: 'type_text', text: 'x' }])).toBeTrue();
    expect(planNeedsConfirmation([{ type: 'power', command: 'lock' }])).toBeTrue();
  });

  it('describes steps in plain language', () => {
    expect(describeIntent({ type: 'open_app', app: 'vscode' })).toBe('Open VS Code');
    expect(describeIntent({ type: 'power', command: 'shutdown' })).toBe('Shut down the PC');
    expect(describeIntent({ type: 'delete_item', path: 'C:\\temp\\a.txt' })).toBe('Delete "C:\\temp\\a.txt"');
  });

  it('accepts the Phase 1 tools from the command registry', () => {
    expect(planToIntents([
      { tool: 'browser', args: { action: 'go_to_tab', tab: 3 } },
      { tool: 'browser', args: { action: 'refresh' } },
      { tool: 'allowed_roots' },
      { tool: 'device_info' }
    ])).toEqual([
      { type: 'browser', action: 'go_to_tab', tab: 3 },
      { type: 'browser', action: 'refresh' },
      { type: 'allowed_roots' },
      { type: 'device_info' }
    ]);
    expect(planNeedsConfirmation([{ type: 'allowed_roots' }, { type: 'device_info' }])).toBeFalse();
    expect(planNeedsConfirmation([{ type: 'browser', action: 'close_tab' }])).toBeTrue();
  });

  it('rejects tools that are not in the registry or have bad browser arguments', () => {
    expect(planToIntents([{ tool: 'show_settings' }])).toBeNull();
    expect(planToIntents([{ tool: 'ref', args: {} }])).toBeNull();
    expect(planToIntents([{ tool: 'browser', args: { action: 'go_to_tab', tab: 9 } }])).toBeNull();
    expect(planToIntents([{ tool: 'browser', args: { action: 'refresh', tab: 2 } }])).toBeNull();
    expect(planToIntents([{ tool: 'browser', args: { action: 'open_url' } }])).toBeNull();
    expect(planToIntents([{ tool: 'browser', args: { action: 'next_tab', url: 'https://x.test' } }])).toBeNull();
  });

  it('accepts the Phase 2 AI tools with strict arguments', () => {
    expect(planToIntents([
      { tool: 'list_apps' },
      { tool: 'switch_app', args: { app: 'vscode' } },
      { tool: 'search_files', args: { query: 'budget' } },
      { tool: 'search_files', args: { query: 'tax', path: 'C:\\Users\\me\\Documents' } }
    ])).toEqual([
      { type: 'list_apps' },
      { type: 'switch_app', app: 'vscode' },
      { type: 'search_files', query: 'budget' },
      { type: 'search_files', query: 'tax', path: 'C:\\Users\\me\\Documents' }
    ]);
    expect(planNeedsConfirmation([{ type: 'list_apps' }, { type: 'search_files', query: 'x' }])).toBeFalse();
    expect(planNeedsConfirmation([{ type: 'switch_app', app: 'chrome' }])).toBeTrue();
  });

  it('rejects Phase 2 commands the AI may not propose, and bad arguments', () => {
    expect(planToIntents([{ tool: 'switch_app', args: { app: 'powershell' } }])).toBeNull();
    expect(planToIntents([{ tool: 'search_files', args: { query: '../secret' } }])).toBeNull();
    expect(planToIntents([{ tool: 'search_files', args: { query: 'x', path: '..\\up' } }])).toBeNull();
    for (const tool of ['open_website', 'web_search', 'copy_item', 'move_item', 'clipboard_read', 'clipboard_clear']) {
      expect(planToIntents([{ tool, args: {} }])).withContext(tool).toBeNull();
    }
  });
});
