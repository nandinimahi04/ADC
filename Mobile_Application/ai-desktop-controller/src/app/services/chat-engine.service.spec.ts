import { ChatEngineService } from './chat-engine.service';
import { DesktopAgentService } from './desktop-agent.service';
import { KeyboardService } from './keyboard.service';
import { parseMessage } from './chat-rules';

/** Phrases the rule-based parser does not understand (checked below). */
const UNKNOWN = {
  writing: 'could you get my writing app ready',
  browse: 'prepare things for my morning reading',
  lock: 'secure my machine while I step away',
  stats: 'how healthy is my machine feeling',
  wipe: 'wipe everything with a terminal script',
  bad: 'prepare everything for me',
  other: 'another unclear request'
};

/**
 * Chat engine + optional local AI: the rule-based parser stays first, AI is
 * only asked when the rules do not understand, plans need the user's "yes",
 * and high-risk steps still go through server-bound confirmation.
 */
describe('ChatEngineService with local AI plans', () => {
  let agent: jasmine.SpyObj<DesktopAgentService>;
  let engine: ChatEngineService;

  beforeEach(() => {
    agent = jasmine.createSpyObj<DesktopAgentService>('DesktopAgentService', [
      'requestAiPlan',
      'openApplication',
      'getSystemInfo',
      'executeSystemCommand',
      'requestConfirmationChallenge'
    ]);
    agent.openApplication.and.resolveTo({ success: true, message: 'ok' });
    agent.getSystemInfo.and.resolveTo({ success: true, message: 'ok', data: { memory: { totalMB: 8192, usedMB: 4096, freeMB: 4096 } } });
    agent.executeSystemCommand.and.resolveTo({ success: true, message: 'ok' });
    agent.requestConfirmationChallenge.and.resolveTo({
      challengeId: 'c1', confirmToken: 'tok', operation: 'system.power', riskLevel: 'CRITICAL', argsHash: 'h', expiresAt: new Date(Date.now() + 60000).toISOString()
    });
    const keyboard = jasmine.createSpyObj<KeyboardService>('KeyboardService', ['typeText']);
    engine = new ChatEngineService(agent, keyboard);
  });

  it('test phrases are not understood by the rule-based parser', () => {
    for (const phrase of Object.values(UNKNOWN)) {
      const intents = parseMessage(phrase);
      expect(intents.length).withContext(phrase).toBe(1);
      expect(intents[0].type).withContext(phrase).toBe('unknown');
    }
  });

  it('uses the rule-based parser first and never calls AI for known commands', async () => {
    const result = await engine.handle('open notepad');
    expect(agent.requestAiPlan).not.toHaveBeenCalled();
    expect(agent.openApplication).toHaveBeenCalledWith('notepad');
    expect(result.replies[0].type).toBe('success');
  });

  it('falls back to the rule-based reply when AI is unavailable', async () => {
    agent.requestAiPlan.and.rejectWith(new Error('AI planning is turned off (ADC_AI_PROVIDER=none).'));
    const result = await engine.handle(UNKNOWN.writing);
    expect(agent.requestAiPlan).toHaveBeenCalledTimes(1);
    expect(result.replies[0].text).toContain("didn't understand");

    // Backs off: the next unknown message does not call AI again right away.
    await engine.handle(UNKNOWN.other);
    expect(agent.requestAiPlan).toHaveBeenCalledTimes(1);
  });

  it('asks before running an AI plan that changes something, then runs it on "yes"', async () => {
    agent.requestAiPlan.and.resolveTo({
      source: 'ai', steps: [{ tool: 'open_app', args: { app: 'notepad' } }], reply: 'Opening Notepad.', attribution: 'Built with Llama'
    });

    const ask = await engine.handle(UNKNOWN.writing);
    expect(ask.replies[0].type).toBe('confirm');
    expect(ask.replies[0].text).toContain('1. Open Notepad');
    expect(ask.replies[0].text).toContain('Built with Llama');
    expect(agent.openApplication).not.toHaveBeenCalled();

    const done = await engine.handle('yes');
    expect(agent.openApplication).toHaveBeenCalledWith('notepad');
    expect(done.replies[0].type).toBe('success');
  });

  it('does nothing when the user says "no" to an AI plan', async () => {
    agent.requestAiPlan.and.resolveTo({ source: 'ai', steps: [{ tool: 'open_app', args: { app: 'chrome' } }] });
    await engine.handle(UNKNOWN.browse);
    const result = await engine.handle('no');
    expect(result.replies[0].text).toContain('cancelled');
    expect(agent.openApplication).not.toHaveBeenCalled();
  });

  it('high-risk AI steps still need their own confirmation and a server challenge', async () => {
    agent.requestAiPlan.and.resolveTo({ source: 'ai', steps: [{ tool: 'power', args: { command: 'lock' } }] });
    await engine.handle(UNKNOWN.lock);
    const second = await engine.handle('yes');                // approves the plan
    expect(agent.executeSystemCommand).not.toHaveBeenCalled();
    expect(agent.requestConfirmationChallenge).toHaveBeenCalledWith('system.power', { command: 'lock' });
    expect(second.replies[0].type).toBe('confirm');

    await engine.handle('yes');                               // approves the power step
    expect(agent.executeSystemCommand).toHaveBeenCalledWith('lock', 'tok');
  });

  it('runs read-only AI plans without asking', async () => {
    agent.requestAiPlan.and.resolveTo({ source: 'ai', steps: [{ tool: 'memory', args: {} }] });
    const result = await engine.handle(UNKNOWN.stats);
    expect(result.replies[0].text).toContain('Local AI plan');
    expect(result.replies[1].text).toContain('RAM usage');
  });

  it('rejects a plan containing a disallowed step and runs nothing', async () => {
    agent.requestAiPlan.and.resolveTo({
      source: 'ai', steps: [{ tool: 'open_app', args: { app: 'notepad' } }, { tool: 'run_command', args: { command: 'format c:' } }]
    });
    const result = await engine.handle(UNKNOWN.bad);
    expect(result.replies[0].type).toBe('error');
    expect(agent.openApplication).not.toHaveBeenCalled();
    expect(engine.hasPending).toBeFalse();
  });

  it('shows the AI reply when it proposes no steps (e.g. refused request)', async () => {
    agent.requestAiPlan.and.resolveTo({ source: 'ai', steps: [], reply: "I can't run commands or scripts." });
    const result = await engine.handle(UNKNOWN.wipe);
    expect(result.replies[0].text).toContain("can't run commands");
  });
});
