import { parseMessage } from './chat-rules';

describe('chat-rules', () => {
  it('parses open and close for all 6 supported apps including typos', () => {
    expect(parseMessage('open chrome')).toEqual([{ type: 'open_app', app: 'chrome' }]);
    expect(parseMessage('launch microsoft edge')).toEqual([{ type: 'open_app', app: 'edge' }]);
    expect(parseMessage('start firefox')).toEqual([{ type: 'open_app', app: 'firefox' }]);
    expect(parseMessage('open notepad')).toEqual([{ type: 'open_app', app: 'notepad' }]);
    expect(parseMessage('open vs code')).toEqual([{ type: 'open_app', app: 'vscode' }]);
    expect(parseMessage('open calculator')).toEqual([{ type: 'open_app', app: 'calculator' }]);
    expect(parseMessage('open chorme')).toEqual([{ type: 'open_app', app: 'chrome' }]);

    expect(parseMessage('close chrome')).toEqual([{ type: 'close_app', app: 'chrome' }]);
    expect(parseMessage('quit notepad')).toEqual([{ type: 'close_app', app: 'notepad' }]);
    expect(parseMessage('exit edge')).toEqual([{ type: 'close_app', app: 'edge' }]);
    expect(parseMessage('kill firefox')).toEqual([{ type: 'close_app', app: 'firefox' }]);
    expect(parseMessage('close vs code')).toEqual([{ type: 'close_app', app: 'vscode' }]);
    expect(parseMessage('close calc')).toEqual([{ type: 'close_app', app: 'calculator' }]);
  });

  it('parses power, maintenance, and hardware telemetry commands', () => {
    expect(parseMessage('shutdown pc')).toEqual([{ type: 'power', command: 'shutdown' }]);
    expect(parseMessage('restart')).toEqual([{ type: 'power', command: 'restart' }]);
    expect(parseMessage('lock pc')).toEqual([{ type: 'power', command: 'lock' }]);
    expect(parseMessage('sleep')).toEqual([{ type: 'power', command: 'sleep' }]);
    expect(parseMessage('clean temp files')).toEqual([{ type: 'cleanup_temp' }]);
    expect(parseMessage('cpu usage')).toEqual([{ type: 'cpu' }]);
    expect(parseMessage('cpu temperature')).toEqual([{ type: 'temperature' }]);
    expect(parseMessage('ram usage')).toEqual([{ type: 'memory' }]);
    expect(parseMessage('battery')).toEqual([{ type: 'battery' }]);
    expect(parseMessage('system info')).toEqual([{ type: 'system_info' }]);
  });

  it('parses keyboard typing, single keys, and combinations preserving exact text', () => {
    expect(parseMessage('type Hello, World and Friends!')).toEqual([
      { type: 'type_text', text: 'Hello, World and Friends!' }
    ]);
    expect(parseMessage('open notepad then type Meeting at 3:00 PM!')).toEqual([
      { type: 'open_app', app: 'notepad' },
      { type: 'type_text', text: 'Meeting at 3:00 PM!' }
    ]);
    expect(parseMessage('press enter')).toEqual([{ type: 'press_key', key: 'enter', label: 'ENTER' }]);
    expect(parseMessage('press ctrl+c')).toEqual([{ type: 'key_combo', keys: ['ctrl', 'c'], label: 'CTRL + C' }]);
    expect(parseMessage('copy')).toEqual([{ type: 'key_combo', keys: ['ctrl', 'c'], label: 'Ctrl + C' }]);
    expect(parseMessage('screenshot')).toEqual([{ type: 'press_key', key: 'printscreen', label: 'Print Screen' }]);
  });

  it('parses mouse move, click, double click, drag, and scroll commands', () => {
    expect(parseMessage('move mouse to 500, 300')).toEqual([{ type: 'mouse_move', x: 500, y: 300 }]);
    expect(parseMessage('move mouse left 50')).toEqual([{ type: 'mouse_move', dx: -50, dy: 0 }]);
    expect(parseMessage('right click at 200, 150')).toEqual([{ type: 'mouse_click', button: 'right', x: 200, y: 150 }]);
    expect(parseMessage('double click')).toEqual([{ type: 'mouse_click', button: 'left', double: true }]);
    expect(parseMessage('drag mouse from 100, 100 to 400, 300')).toEqual([
      { type: 'mouse_drag', button: 'left', fromX: 100, fromY: 100, toX: 400, toY: 300 }
    ]);
    expect(parseMessage('scroll down 5')).toEqual([{ type: 'mouse_scroll', direction: 'down', amount: 5 }]);
  });

  it('parses file operations, logs, and disconnect commands', () => {
    expect(parseMessage('list drives')).toEqual([{ type: 'list_drives' }]);
    expect(parseMessage('list files in C:\\Users')).toEqual([{ type: 'list_dir', path: 'C:\\Users' }]);
    expect(parseMessage('open file C:\\temp\\notes.txt')).toEqual([{ type: 'open_file', path: 'C:\\temp\\notes.txt' }]);
    expect(parseMessage('close file C:\\temp\\notes.txt')).toEqual([{ type: 'close_file', path: 'C:\\temp\\notes.txt' }]);
    expect(parseMessage('create folder Docs in C:\\temp')).toEqual([{ type: 'create_folder', name: 'Docs', path: 'C:\\temp' }]);
    expect(parseMessage('rename C:\\temp\\a.txt to b.txt')).toEqual([{ type: 'rename_item', path: 'C:\\temp\\a.txt', newName: 'b.txt' }]);
    expect(parseMessage('delete file C:\\temp\\a.txt')).toEqual([{ type: 'delete_item', path: 'C:\\temp\\a.txt' }]);
    expect(parseMessage('show logs')).toEqual([{ type: 'show_logs', limit: 10 }]);
    expect(parseMessage('clear logs')).toEqual([{ type: 'clear_logs' }]);
    expect(parseMessage('disconnect')).toEqual([{ type: 'disconnect' }]);
  });
});
