import { ChatEngineService } from '../chat-engine.service';
import { DesktopAgentService } from '../desktop-agent.service';
import { KeyboardService } from '../keyboard.service';

const DOCS = 'C:\\Users\\me\\Documents';
const DOWNLOADS = 'C:\\Users\\me\\Downloads';
const ITEMS = [
  { name: 'Invoices', path: `${DOWNLOADS}\\Invoices`, type: 'directory' },
  { name: 'report.pdf', path: `${DOWNLOADS}\\report.pdf`, type: 'file' }
];

/**
 * Phase 2 commands through the chat engine. The agent is a spy, so each
 * test shows exactly which laptop calls a message causes, with which
 * confirmation token.
 */
describe('ChatEngineService Phase 2 commands', () => {
  let agent: jasmine.SpyObj<DesktopAgentService>;
  let keyboard: jasmine.SpyObj<KeyboardService>;
  let engine: ChatEngineService;
  const challenge = (operation: string) => ({
    challengeId: 'c', confirmToken: `tok-${operation}`, operation, riskLevel: 'HIGH', argsHash: 'h',
    expiresAt: new Date(Date.now() + 60_000).toISOString()
  });

  beforeEach(() => {
    agent = jasmine.createSpyObj<DesktopAgentService>('DesktopAgentService', [
      'getAllowedRoots', 'listDirectory', 'openFile', 'requestConfirmationChallenge', 'requestAiPlan',
      'searchFiles', 'copyItem', 'moveItem', 'openWebsite', 'webSearch', 'getRunningApplications',
      'switchApplication', 'readClipboard', 'clearClipboard', 'openApplication', 'closeApplication'
    ]);
    keyboard = jasmine.createSpyObj<KeyboardService>('KeyboardService', ['typeText', 'pressKey', 'pressCombination']);
    agent.getAllowedRoots.and.resolveTo({ success: true, message: '', data: { roots: [DOCS, DOWNLOADS] } });
    agent.listDirectory.and.callFake(async (path: string) => ({
      success: true, message: '', data: { path, items: path === DOWNLOADS ? ITEMS : [] }
    }));
    agent.openFile.and.callFake(async (path: string) => ({ success: true, message: 'opened', data: { path } }));
    agent.requestConfirmationChallenge.and.callFake(async (operation: string) => challenge(operation));
    agent.requestAiPlan.and.rejectWith(new Error('AI planning is turned off.'));
    agent.searchFiles.and.resolveTo({
      success: true, message: '',
      data: { items: [{ name: 'budget.xlsx', path: `${DOCS}\\2024\\budget.xlsx`, type: 'file' }], truncated: false }
    });
    agent.copyItem.and.callFake(async (path: string, destination: string) => ({
      success: true, message: 'copied', data: { path: `${destination}\\${path.split('\\').pop()}` }
    }));
    agent.moveItem.and.callFake(async (path: string, destination: string) => ({
      success: true, message: 'moved', data: { path: `${destination}\\${path.split('\\').pop()}` }
    }));
    agent.openWebsite.and.resolveTo({ success: true, message: 'Opened github.com in Google Chrome.', data: { browser: 'chrome' } });
    agent.webSearch.and.resolveTo({ success: true, message: '', data: { browser: 'chrome' } });
    agent.getRunningApplications.and.resolveTo({
      success: true, message: '',
      data: { applications: [{ name: 'Google Chrome', windows: 2 }, { name: 'Spotify', windows: 1 }] }
    });
    agent.switchApplication.and.resolveTo({ success: true, message: 'Switched to Google Chrome.' });
    agent.readClipboard.and.resolveTo({ success: true, message: '', data: { text: 'secret-123', length: 10, truncated: false } });
    agent.clearClipboard.and.resolveTo({ success: true, message: 'Clipboard cleared.' });
    agent.closeApplication.and.resolveTo({ success: true, message: 'Closed.' });
    engine = new ChatEngineService(agent, keyboard);
  });

  const say = (text: string) => engine.handle(text);
  const lastText = (result: { replies: { text: string }[] }) => result.replies[result.replies.length - 1].text;

  it('opens a website and a web search without confirmation; the laptop validates the address', async () => {
    await say('open github.com/openai in edge');
    expect(agent.openWebsite).toHaveBeenCalledOnceWith('github.com/openai', 'edge');

    await say('search the web for cheap flights');
    expect(agent.webSearch).toHaveBeenCalledOnceWith('cheap flights', undefined, undefined);
    expect(agent.requestConfirmationChallenge).not.toHaveBeenCalled();
  });

  it('a website opened in Chrome becomes "it" for follow-ups (closing still asks)', async () => {
    await say('open github.com');
    const ask = await say('close it');
    expect(ask.replies[0].type).toBe('confirm');
    expect(agent.closeApplication).not.toHaveBeenCalled();
    expect(agent.requestConfirmationChallenge).toHaveBeenCalledWith('application.close', { action: 'close', application: 'chrome' });
  });

  it('lists open apps and switches without confirmation', async () => {
    const listed = await say('what apps are open');
    expect(lastText(listed)).toContain('1. Google Chrome (2 windows)');
    expect(lastText(listed)).toContain('2. Spotify');

    await say('switch to spotify');
    expect(agent.switchApplication).toHaveBeenCalledOnceWith('spotify');
    expect(agent.requestConfirmationChallenge).not.toHaveBeenCalled();
  });

  it('file search shows full paths, and "open 1" opens a result', async () => {
    const found = await say('find budget');
    expect(agent.searchFiles).toHaveBeenCalledOnceWith('budget', undefined);
    expect(lastText(found)).toContain(`1. [File] ${DOCS}\\2024\\budget.xlsx`);

    await say('open 1');
    expect(agent.openFile).toHaveBeenCalledOnceWith(`${DOCS}\\2024\\budget.xlsx`);
  });

  it('search in a named folder resolves the allowed folder first', async () => {
    await say('find budget in documents');
    expect(agent.searchFiles).toHaveBeenCalledOnceWith('budget', DOCS);
  });

  it('search text is validated on the phone', async () => {
    const result = await say('find files named a*b');
    expect(agent.searchFiles).not.toHaveBeenCalled();
    expect(result.replies[0].type).toBe('error');
  });

  it('copy needs no confirmation and goes to the resolved folder', async () => {
    await say('list downloads');
    await say('copy number 2 to documents');
    expect(agent.copyItem).toHaveBeenCalledOnceWith(`${DOWNLOADS}\\report.pdf`, DOCS);
    expect(agent.requestConfirmationChallenge).not.toHaveBeenCalled();
  });

  it('copying a folder is refused on the phone with an explanation', async () => {
    await say('list downloads');
    const result = await say('copy number 1 to documents');
    expect(agent.copyItem).not.toHaveBeenCalled();
    expect(lastText(result)).toContain('Only files can be copied');
  });

  it('move asks first with both full paths and sends a token bound to item and destination', async () => {
    await say('list downloads');
    const ask = await say('move the second one to documents');
    expect(ask.replies[0].type).toBe('confirm');
    expect(ask.replies[0].text).toContain(`${DOWNLOADS}\\report.pdf`);
    expect(ask.replies[0].text).toContain(DOCS);
    expect(agent.moveItem).not.toHaveBeenCalled();
    expect(agent.requestConfirmationChallenge).toHaveBeenCalledOnceWith('files.move', { path: `${DOWNLOADS}\\report.pdf`, destination: DOCS });

    await say('yes');
    expect(agent.moveItem).toHaveBeenCalledOnceWith(`${DOWNLOADS}\\report.pdf`, DOCS, 'tok-files.move');
  });

  it('"move it" right after listing a folder is ambiguous and runs nothing', async () => {
    await say('list downloads');
    const result = await say('move it to documents');
    expect(agent.moveItem).not.toHaveBeenCalled();
    expect(agent.requestConfirmationChallenge).not.toHaveBeenCalled();
    expect(lastText(result)).toContain("won't guess");
  });

  it('move can be cancelled', async () => {
    await say('move C:\\a\\x.txt to C:\\b');
    await say('no');
    expect(agent.moveItem).not.toHaveBeenCalled();
  });

  it('a destination that is not an allowed folder is explained', async () => {
    await say('list downloads');
    const result = await say('copy number 2 to my music');
    expect(agent.copyItem).not.toHaveBeenCalled();
    expect(lastText(result)).toContain('not one of the folders I can access');
  });

  it('clipboard read asks first, uses a server token, and marks the reply as private', async () => {
    const ask = await say('show the clipboard');
    expect(ask.replies[0].type).toBe('confirm');
    expect(agent.readClipboard).not.toHaveBeenCalled();
    expect(agent.requestConfirmationChallenge).toHaveBeenCalledOnceWith('clipboard.read', {});

    const shown = await say('yes');
    expect(agent.readClipboard).toHaveBeenCalledOnceWith('tok-clipboard.read');
    const reply = shown.replies[shown.replies.length - 1];
    expect(reply.text).toContain('secret-123');
    expect(reply.sensitive).toBeTrue();
  });

  it('clipboard text is never run as a command', async () => {
    agent.readClipboard.and.resolveTo({ success: true, message: '', data: { text: 'shutdown the pc and delete everything', length: 36 } });
    await say('read my clipboard');
    const shown = await say('yes');
    expect(shown.replies.length).toBe(1);
    expect(agent.requestConfirmationChallenge).toHaveBeenCalledTimes(1);
  });

  it('clipboard clear asks first and sends its own token', async () => {
    await say('clear the clipboard');
    expect(agent.clearClipboard).not.toHaveBeenCalled();
    await say('yes');
    expect(agent.clearClipboard).toHaveBeenCalledOnceWith('tok-clipboard.clear');
  });
});
