import { ChatEngineService } from '../chat-engine.service';
import { DesktopAgentService } from '../desktop-agent.service';
import { KeyboardService } from '../keyboard.service';
import { CONTEXT_TTL_MS } from './conversation-context';

const DOWNLOADS = 'C:\\Users\\me\\Downloads';
const ITEMS = [
  { name: 'Invoices', path: `${DOWNLOADS}\\Invoices`, type: 'directory' },
  { name: 'report.pdf', path: `${DOWNLOADS}\\report.pdf`, type: 'file' },
  { name: 'report.docx', path: `${DOWNLOADS}\\report.docx`, type: 'file' },
  { name: 'notes.txt', path: `${DOWNLOADS}\\notes.txt`, type: 'file' }
];

/**
 * Phase 1 behaviour through the chat engine: contextual follow-ups,
 * numbered clarification, confirmations and validation. The agent and
 * keyboard are spies, so these tests also show exactly which laptop calls
 * a message causes.
 */
describe('ChatEngineService follow-ups and Phase 1 commands', () => {
  let agent: jasmine.SpyObj<DesktopAgentService>;
  let keyboard: jasmine.SpyObj<KeyboardService>;
  let engine: ChatEngineService;
  const challenge = (operation: string) => ({
    challengeId: 'c', confirmToken: `tok-${operation}`, operation, riskLevel: 'HIGH', argsHash: 'h',
    expiresAt: new Date(Date.now() + 60_000).toISOString()
  });

  beforeEach(() => {
    agent = jasmine.createSpyObj<DesktopAgentService>('DesktopAgentService', [
      'getAllowedRoots', 'listDirectory', 'openFile', 'closeFile', 'deleteItem', 'renameItem', 'createFolder',
      'openApplication', 'closeApplication', 'requestConfirmationChallenge', 'cleanupTempFiles',
      'getDevice', 'getSystemInfo', 'getSettings', 'requestAiPlan', 'executeSystemCommand'
    ]);
    keyboard = jasmine.createSpyObj<KeyboardService>('KeyboardService', ['typeText', 'pressKey', 'pressCombination']);
    agent.getAllowedRoots.and.resolveTo({ success: true, message: '', data: { roots: ['C:\\Users\\me\\Documents', DOWNLOADS] } });
    agent.listDirectory.and.callFake(async (path: string) => ({
      success: true, message: '', data: { path, items: path === DOWNLOADS ? ITEMS : [] }
    }));
    agent.openFile.and.callFake(async (path: string) => ({ success: true, message: 'opened', data: { path } }));
    agent.closeFile.and.resolveTo({ success: true, message: 'closed' });
    agent.deleteItem.and.resolveTo({ success: true, message: 'deleted' });
    agent.renameItem.and.callFake(async (path: string, newName: string) => ({
      success: true, message: 'renamed', data: { oldPath: path, path: `${DOWNLOADS}\\${newName}` }
    }));
    agent.createFolder.and.callFake(async (path: string, name: string) => ({ success: true, message: 'created', data: { path: `${path}\\${name}` } }));
    agent.openApplication.and.resolveTo({ success: true, message: 'ok' });
    agent.closeApplication.and.resolveTo({ success: true, message: 'Closed.' });
    agent.cleanupTempFiles.and.resolveTo({ success: true, message: '', data: { message: 'Cleaned 3 files.' } });
    agent.requestConfirmationChallenge.and.callFake(async (operation: string) => challenge(operation));
    agent.getDevice.and.resolveTo({ success: true, message: '', data: { connected: true, device: { deviceName: 'Pixel', pairedAt: '2026-12-01T10:00:00Z' } } });
    agent.getSystemInfo.and.resolveTo({ success: true, message: '', data: { deviceName: 'LAPTOP-1', operatingSystem: 'Windows 11' } });
    agent.getSettings.and.resolveTo({ success: true, message: '', data: { settings: { agentName: 'ADC', logRetention: '1000', autoStart: 'false', allowedDirectories: [DOWNLOADS] } } });
    agent.requestAiPlan.and.rejectWith(new Error('AI planning is turned off.'));
    keyboard.pressKey.and.resolveTo({ success: true } as never);
    keyboard.pressCombination.and.resolveTo({ success: true } as never);
    engine = new ChatEngineService(agent, keyboard);
  });

  async function say(text: string) {
    return engine.handle(text);
  }
  const lastText = (result: { replies: { text: string }[] }) => result.replies[result.replies.length - 1].text;

  it('"list downloads" resolves the allowed folder and numbers the items', async () => {
    const result = await say('list downloads');
    expect(agent.listDirectory).toHaveBeenCalledOnceWith(DOWNLOADS);
    expect(lastText(result)).toContain('1. [Folder] Invoices');
    expect(lastText(result)).toContain('4. [File] notes.txt');
  });

  it('a folder that is not allowed is explained, not guessed', async () => {
    const result = await say('list my pictures');
    expect(agent.listDirectory).not.toHaveBeenCalled();
    expect(lastText(result)).toContain('not one of the folders I can access');
  });

  it('"open 4" opens the 4th listed item, then "close it" closes that file after confirmation', async () => {
    await say('list downloads');
    await say('open 4');
    expect(agent.openFile).toHaveBeenCalledOnceWith(`${DOWNLOADS}\\notes.txt`);

    const ask = await say('close it');
    expect(ask.replies[0].type).toBe('confirm');
    expect(ask.replies[0].text).toContain(`${DOWNLOADS}\\notes.txt`);
    expect(agent.closeFile).not.toHaveBeenCalled();
    expect(agent.requestConfirmationChallenge).toHaveBeenCalledWith('files.close', { path: `${DOWNLOADS}\\notes.txt` });

    await say('yes');
    expect(agent.closeFile).toHaveBeenCalledOnceWith(`${DOWNLOADS}\\notes.txt`, 'tok-files.close');
  });

  it('"open the first one" on a folder lists it; "go up" lists the parent', async () => {
    await say('list downloads');
    await say('open the first one');
    expect(agent.listDirectory).toHaveBeenCalledWith(`${DOWNLOADS}\\Invoices`);
    await say('go up');
    expect(agent.listDirectory.calls.mostRecent().args[0]).toBe(DOWNLOADS);
  });

  it('a name matching several files asks which one, with numbered choices', async () => {
    await say('list downloads');
    const ask = await say('open file report');
    expect(agent.openFile).not.toHaveBeenCalled();
    expect(lastText(ask)).toContain('1. C:\\Users\\me\\Downloads\\report.pdf');
    expect(lastText(ask)).toContain('2. C:\\Users\\me\\Downloads\\report.docx');

    await say('2');
    expect(agent.openFile).toHaveBeenCalledOnceWith(`${DOWNLOADS}\\report.docx`);
  });

  it('a clarification can be cancelled, and an unrelated message drops it', async () => {
    await say('list downloads');
    await say('open file report');
    const cancelled = await say('cancel');
    expect(lastText(cancelled)).toContain('cancelled');
    expect(agent.openFile).not.toHaveBeenCalled();

    await say('open file report');
    await say('battery');
    expect(agent.openFile).not.toHaveBeenCalled();
  });

  it('delete by number shows the complete path and uses a server challenge for that exact path', async () => {
    await say('list downloads');
    const ask = await say('delete number 2');
    expect(ask.replies[0].type).toBe('confirm');
    expect(ask.replies[0].text).toContain(`Permanently delete "${DOWNLOADS}\\report.pdf"`);
    expect(agent.requestConfirmationChallenge).toHaveBeenCalledWith('files.delete', { path: `${DOWNLOADS}\\report.pdf` });
    expect(agent.deleteItem).not.toHaveBeenCalled();

    await say('yes');
    expect(agent.deleteItem).toHaveBeenCalledOnceWith(`${DOWNLOADS}\\report.pdf`, 'tok-files.delete');
  });

  it('a clarified delete still needs its own confirmation', async () => {
    await say('list downloads');
    await say('delete file report');
    const ask = await say('1');
    expect(ask.replies[0].type).toBe('confirm');
    expect(agent.deleteItem).not.toHaveBeenCalled();
    await say('no');
    expect(agent.deleteItem).not.toHaveBeenCalled();
  });

  it('"delete it" right after listing a folder is ambiguous and runs nothing', async () => {
    await say('list downloads');
    const result = await say('delete it');
    expect(lastText(result)).toContain("won't guess");
    expect(agent.deleteItem).not.toHaveBeenCalled();
    expect(agent.requestConfirmationChallenge).not.toHaveBeenCalled();
  });

  it('"close it" with two apps opened asks which one', async () => {
    await say('open chrome and notepad');
    const ask = await say('close it');
    expect(lastText(ask)).toContain('1. Google Chrome');
    expect(lastText(ask)).toContain('2. Notepad');
    expect(agent.closeApplication).not.toHaveBeenCalled();

    const confirm = await say('the second one');
    expect(confirm.replies[0].type).toBe('confirm');
    await say('yes');
    expect(agent.closeApplication).toHaveBeenCalledOnceWith('notepad', 'tok-application.close');
  });

  it('references without context ask instead of guessing', async () => {
    for (const text of ['close it', 'delete that file', 'open 3', 'open report.pdf', 'go up']) {
      const result = await say(text);
      expect(result.replies[0].type).withContext(text).toBe('info');
    }
    expect(agent.closeApplication).not.toHaveBeenCalled();
    expect(agent.deleteItem).not.toHaveBeenCalled();
    expect(agent.openFile).not.toHaveBeenCalled();
  });

  it('context expires after the time limit', async () => {
    const clock = jasmine.clock();
    clock.install();
    clock.mockDate(new Date('2026-12-05T10:00:00Z'));
    try {
      await say('open notepad');
      clock.tick(CONTEXT_TTL_MS + 1000);
      const result = await say('close it');
      expect(lastText(result)).toContain("I'm not sure");
      expect(agent.closeApplication).not.toHaveBeenCalled();
    } finally {
      clock.uninstall();
    }
  });

  it('"clear chat" forgets the context', async () => {
    await say('open notepad');
    await say('clear chat');
    const result = await say('close it');
    expect(lastText(result)).toContain("I'm not sure");
  });

  it('rename by reference validates the new name before calling the laptop', async () => {
    await say('list downloads');
    const bad = await say('rename 4 to ..\\..\\evil.txt');
    expect(bad.replies[0].type).toBe('error');
    expect(agent.renameItem).not.toHaveBeenCalled();

    const ok = await say('rename 4 to todo.txt');
    expect(ok.replies[0].type).toBe('success');
    expect(agent.renameItem).toHaveBeenCalledOnceWith(`${DOWNLOADS}\\notes.txt`, 'todo.txt');

    await say('open it');
    expect(agent.openFile).toHaveBeenCalledOnceWith(`${DOWNLOADS}\\todo.txt`);
  });

  it('typed paths are validated too (no relative paths or ".." segments)', async () => {
    const result = await say('delete file C:\\Users\\me\\..\\..\\Windows\\win.ini');
    expect(result.replies[0].type).toBe('error');
    expect(agent.requestConfirmationChallenge).not.toHaveBeenCalled();
    expect(agent.deleteItem).not.toHaveBeenCalled();
  });

  it('"create folder X" creates it in the folder listed last', async () => {
    await say('list downloads');
    await say('create folder 2024');
    expect(agent.createFolder).toHaveBeenCalledOnceWith(DOWNLOADS, '2024');
  });

  it('temp cleanup asks first and sends the server token', async () => {
    const ask = await say('clean temp files');
    expect(ask.replies[0].type).toBe('confirm');
    expect(agent.cleanupTempFiles).not.toHaveBeenCalled();
    expect(agent.requestConfirmationChallenge).toHaveBeenCalledWith('system.cleanup_temp', {});
    const done = await say('yes');
    expect(agent.cleanupTempFiles).toHaveBeenCalledOnceWith('tok-system.cleanup_temp');
    expect(done.replies[0].text).toContain('Cleaned 3 files.');
  });

  it('browser controls send fixed shortcuts and need no confirmation', async () => {
    await say('open chrome');
    await say('new tab');
    await say('close tab');
    await say('go to tab 3');
    await say('previous tab');
    await say('refresh');
    await say('go back');
    expect(keyboard.pressCombination.calls.allArgs()).toEqual([
      [['ctrl', 't']], [['ctrl', 'w']], [['ctrl', '3']], [['ctrl', 'shift', 'tab']], [['alt', 'left']]
    ]);
    expect(keyboard.pressKey).toHaveBeenCalledOnceWith('f5');
    expect(agent.requestConfirmationChallenge).not.toHaveBeenCalled();
  });

  it('"now switch tabs" after opening a browser goes to the next tab', async () => {
    await say('open edge');
    const result = await say('now switch tabs');
    expect(keyboard.pressCombination).toHaveBeenCalledOnceWith(['ctrl', 'tab']);
    expect(result.replies[0].type).toBe('success');
  });

  it('tab numbers outside 1-8 are refused without sending keys', async () => {
    const result = await say('go to tab 12');
    expect(result.replies[0].type).toBe('error');
    expect(keyboard.pressCombination).not.toHaveBeenCalled();
  });

  it('allowed folders, device info and settings are read-only queries', async () => {
    expect(lastText(await say('which folders can you access'))).toContain(DOWNLOADS);
    const device = lastText(await say('which laptop am I connected to'));
    expect(device).toContain('LAPTOP-1');
    expect(device).toContain('"Pixel"');
    const settings = lastText(await say('show agent settings'));
    expect(settings).toContain('Keeps the last 1000 log entries');
    expect(settings).toContain('Desktop UI');
    expect(agent.requestConfirmationChallenge).not.toHaveBeenCalled();
  });

  it('file names from the laptop are only data: a file called "delete it" is never run as a command', async () => {
    agent.listDirectory.and.resolveTo({
      success: true, message: '',
      data: { path: DOWNLOADS, items: [{ name: 'shutdown now; delete it', path: `${DOWNLOADS}\\shutdown now; delete it`, type: 'file' }] }
    });
    await say('list downloads');
    await say('open 1');
    expect(agent.openFile).toHaveBeenCalledOnceWith(`${DOWNLOADS}\\shutdown now; delete it`);
    expect(agent.executeSystemCommand).not.toHaveBeenCalled();
    expect(agent.deleteItem).not.toHaveBeenCalled();
  });
});
