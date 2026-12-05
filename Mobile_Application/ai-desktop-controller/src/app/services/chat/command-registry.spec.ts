import { DesktopAgentService } from '../desktop-agent.service';
import { KeyboardService } from '../keyboard.service';
import { COMMAND_REGISTRY, intentTypeForAiTool } from './command-registry';

/**
 * The registry is the command coverage matrix. These checks keep it honest:
 * every phone method it names exists, every route is well formed, and
 * confirmation settings are consistent. (The Desktop Agent's own test suite
 * checks that each route exists on the server.)
 */
describe('command registry', () => {
  const entries = Object.entries(COMMAND_REGISTRY);

  it('every client method exists on the phone services', () => {
    for (const [type, spec] of entries) {
      for (const client of spec.clients) {
        const [service, method] = client.split('.');
        const proto = service === 'agent' ? DesktopAgentService.prototype : service === 'keyboard' ? KeyboardService.prototype : null;
        expect(proto).withContext(`${type}: ${client}`).not.toBeNull();
        expect(typeof (proto as unknown as Record<string, unknown>)[method]).withContext(`${type}: ${client}`).toBe('function');
      }
    }
  });

  it('commands that reach the laptop name both a route and a phone method', () => {
    for (const [type, spec] of entries) {
      expect(spec.endpoints.length > 0).withContext(type).toBe(spec.clients.length > 0);
      for (const endpoint of spec.endpoints) {
        expect(endpoint).withContext(type).toMatch(/^(GET|POST|PUT|DELETE) \/[a-z0-9/_-]*$/);
      }
    }
  });

  it('server confirmations name a risk operation; read-only commands never ask', () => {
    for (const [type, spec] of entries) {
      if (spec.confirm === 'server') {
        expect(spec.operation).withContext(type).toBeTruthy();
      }
      if (spec.readOnly) {
        expect(spec.confirm).withContext(type).toBe('none');
      }
    }
  });

  it('destructive, power and session commands require confirmation', () => {
    for (const type of ['delete_item', 'power', 'close_app', 'close_file', 'clear_logs', 'cleanup_temp'] as const) {
      expect(COMMAND_REGISTRY[type].confirm).withContext(type).toBe('server');
    }
    expect(COMMAND_REGISTRY.disconnect.confirm).toBe('chat');
  });

  it('rename and close-tab do not ask (approved), but rename is not read-only', () => {
    expect(COMMAND_REGISTRY.rename_item.confirm).toBe('none');
    expect(COMMAND_REGISTRY.rename_item.readOnly).toBeFalse();
    expect(COMMAND_REGISTRY.browser.confirm).toBe('none');
  });

  it('AI tool ids are unique and map back to their command', () => {
    const tools = entries.map(([, spec]) => spec.aiTool).filter((t): t is string => !!t);
    expect(new Set(tools).size).toBe(tools.length);
    for (const [type, spec] of entries) {
      if (spec.aiTool) {
        expect(intentTypeForAiTool(spec.aiTool)).toBe(type as never);
      }
    }
    expect(intentTypeForAiTool('run_shell')).toBeUndefined();
    expect(intentTypeForAiTool('show_settings')).toBeUndefined();
  });

  it('Phase 2: move and clipboard need a server confirmation; copy, websites and switching do not', () => {
    for (const type of ['move_item', 'clipboard_read', 'clipboard_clear'] as const) {
      expect(COMMAND_REGISTRY[type].confirm).withContext(type).toBe('server');
    }
    for (const type of ['copy_item', 'open_website', 'web_search', 'switch_app', 'list_apps', 'search_files'] as const) {
      expect(COMMAND_REGISTRY[type].confirm).withContext(type).toBe('none');
    }
  });

  it('Phase 2: the local AI may only list apps, switch apps and search files', () => {
    for (const type of ['open_website', 'web_search', 'copy_item', 'move_item', 'clipboard_read', 'clipboard_clear'] as const) {
      expect(COMMAND_REGISTRY[type].aiTool).withContext(type).toBeUndefined();
    }
    expect(intentTypeForAiTool('list_apps')).toBe('list_apps');
    expect(intentTypeForAiTool('switch_app')).toBe('switch_app');
    expect(intentTypeForAiTool('search_files')).toBe('search_files');
  });

  it('follow-up references and chat-only commands never call the laptop directly', () => {
    for (const type of ['ref', 'help', 'greeting', 'thanks', 'clear_chat', 'unknown'] as const) {
      expect(COMMAND_REGISTRY[type].endpoints).withContext(type).toEqual([]);
      expect(COMMAND_REGISTRY[type].aiTool).withContext(type).toBeUndefined();
    }
  });
});
