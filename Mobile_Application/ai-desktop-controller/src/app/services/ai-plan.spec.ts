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
});
