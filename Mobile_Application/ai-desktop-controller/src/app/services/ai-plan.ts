/**
 * ai-plan.ts
 * ---------------------------------------------------------------
 * Maps an AI action plan from the Desktop Agent onto the same typed
 * Intents produced by the rule-based parser (chat-rules.ts).
 *
 * The agent already validated the plan; this is an independent second
 * check on the phone. Any step that is not an exact, allowlisted shape is
 * rejected and the whole plan is discarded. Nothing here executes
 * anything: intents run through ChatEngineService, which asks the user
 * first and uses server-bound confirmation for high-risk steps.
 * ---------------------------------------------------------------
 */

import { APP_LABELS, AppName, BrowserAction, Intent, MouseButton, POWER_LABELS, PowerCommand, ScrollDirection } from './chat-rules';
import { COMMAND_REGISTRY, intentTypeForAiTool } from './chat/command-registry';

const BROWSER_ACTIONS: readonly BrowserAction[] = [
  'new_tab', 'close_tab', 'next_tab', 'previous_tab', 'go_to_tab', 'last_tab', 'refresh', 'back', 'forward'
];

export interface AiPlanStep {
  tool: string;
  args?: Record<string, unknown>;
  risk?: string;
}

export interface AiPlanResponse {
  source: 'ai';
  steps: AiPlanStep[];
  reply?: string;
  risk?: string;
  requiresConfirmation?: boolean;
  model?: string;
  attribution?: string;
}

const MAX_STEPS = 5;
const APPS: readonly AppName[] = ['chrome', 'edge', 'firefox', 'notepad', 'vscode', 'calculator'];
const POWER: readonly PowerCommand[] = ['shutdown', 'restart', 'lock', 'sleep'];
const BUTTONS: readonly MouseButton[] = ['left', 'right', 'middle'];
const DIRECTIONS: readonly ScrollDirection[] = ['up', 'down', 'left', 'right'];
const KEY_NAME = /^[a-z0-9]{1,12}$/;
const WINDOWS_PATH = /^[A-Za-z]:\\[^\u0000-\u001f<>"|?*]*$/;
const FILE_NAME = /^[^\u0000-\u001f\\/:*?"<>|]{1,255}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;


class PlanRejected extends Error {}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function onlyKeys(args: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new PlanRejected(`unexpected argument "${key}"`);
    }
  }
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new PlanRejected('value not allowed');
  }
  return value as T;
}

function int(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new PlanRejected('number out of range');
  }
  return value;
}

function optionalInt(value: unknown, min: number, max: number): number | undefined {
  return value === undefined ? undefined : int(value, min, max);
}

function windowsPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 260 || !WINDOWS_PATH.test(value)
    || value.split(/[\\/]/).includes('..')) {
    throw new PlanRejected('invalid path');
  }
  return value;
}

function fileName(value: unknown): string {
  if (typeof value !== 'string' || !FILE_NAME.test(value) || value === '..' || value === '.') {
    throw new PlanRejected('invalid name');
  }
  return value;
}

function keyName(value: unknown): string {
  if (typeof value !== 'string' || !KEY_NAME.test(value)) {
    throw new PlanRejected('invalid key');
  }
  return value;
}

function parseStep(step: unknown): Intent {
  if (!isPlainObject(step) || typeof step['tool'] !== 'string') {
    throw new PlanRejected('malformed step');
  }
  const tool = step['tool'];
  const args = step['args'] === undefined ? {} : step['args'];
  if (!isPlainObject(args)) {
    throw new PlanRejected('malformed arguments');
  }

  switch (tool) {
    case 'open_app':
    case 'close_app':
      onlyKeys(args, ['app']);
      return { type: tool, app: oneOf(args['app'], APPS) };

    case 'power':
      onlyKeys(args, ['command']);
      return { type: 'power', command: oneOf(args['command'], POWER) };

    case 'cleanup_temp':
    case 'battery':
    case 'cpu':
    case 'temperature':
    case 'memory':
    case 'system_info':
    case 'connection':
    case 'list_drives':
    case 'allowed_roots':
    case 'device_info':
    case 'list_apps':
      onlyKeys(args, []);
      return { type: tool } as Intent;

    case 'type_text': {
      onlyKeys(args, ['text']);
      const text = args['text'];
      if (typeof text !== 'string' || text.length < 1 || text.length > 500 || CONTROL.test(text)) {
        throw new PlanRejected('invalid text');
      }
      return { type: 'type_text', text };
    }

    case 'press_key':
      onlyKeys(args, ['key']);
      return { type: 'press_key', key: keyName(args['key']) };

    case 'key_combo': {
      onlyKeys(args, ['keys']);
      const keys = args['keys'];
      if (!Array.isArray(keys) || keys.length < 2 || keys.length > 4) {
        throw new PlanRejected('invalid key combination');
      }
      return { type: 'key_combo', keys: keys.map(keyName) };
    }

    case 'mouse_move': {
      onlyKeys(args, ['x', 'y', 'dx', 'dy']);
      const x = optionalInt(args['x'], 0, 10000);
      const y = optionalInt(args['y'], 0, 10000);
      const dx = optionalInt(args['dx'], -5000, 5000);
      const dy = optionalInt(args['dy'], -5000, 5000);
      const absolute = x !== undefined && y !== undefined;
      if (!absolute && dx === undefined && dy === undefined) {
        throw new PlanRejected('mouse_move needs x+y or dx/dy');
      }
      return absolute ? { type: 'mouse_move', x, y } : { type: 'mouse_move', dx, dy };
    }

    case 'mouse_click': {
      onlyKeys(args, ['button', 'double']);
      const double = args['double'];
      if (double !== undefined && typeof double !== 'boolean') {
        throw new PlanRejected('invalid double');
      }
      return { type: 'mouse_click', button: oneOf(args['button'], BUTTONS), double: double === true };
    }

    case 'mouse_scroll':
      onlyKeys(args, ['direction', 'amount']);
      return { type: 'mouse_scroll', direction: oneOf(args['direction'], DIRECTIONS), amount: int(args['amount'], 1, 50) };

    case 'list_dir':
    case 'open_file':
    case 'delete_item':
      onlyKeys(args, ['path']);
      return { type: tool, path: windowsPath(args['path']) };

    case 'create_folder':
      onlyKeys(args, ['path', 'name']);
      return { type: 'create_folder', path: windowsPath(args['path']), name: fileName(args['name']) };

    case 'rename_item':
      onlyKeys(args, ['path', 'newName']);
      return { type: 'rename_item', path: windowsPath(args['path']), newName: fileName(args['newName']) };

    case 'show_logs':
      onlyKeys(args, ['limit']);
      return { type: 'show_logs', limit: optionalInt(args['limit'], 1, 100) };

    case 'switch_app':
      onlyKeys(args, ['app']);
      // Known apps only: the AI never names an arbitrary program.
      return { type: 'switch_app', app: oneOf(args['app'], APPS) };

    case 'search_files': {
      onlyKeys(args, ['query', 'path']);
      const query = fileName(args['query']);
      if (query.length > 100) {
        throw new PlanRejected('search text too long');
      }
      return args['path'] === undefined
        ? { type: 'search_files', query }
        : { type: 'search_files', query, path: windowsPath(args['path']) };
    }

    case 'browser': {
      onlyKeys(args, ['action', 'tab']);
      const action = oneOf(args['action'], BROWSER_ACTIONS);
      if (action === 'go_to_tab') {
        return { type: 'browser', action, tab: int(args['tab'], 1, 8) };
      }
      if (args['tab'] !== undefined) {
        throw new PlanRejected('tab is only for go_to_tab');
      }
      return { type: 'browser', action };
    }

    default:
      throw new PlanRejected(`tool "${tool.slice(0, 40)}" is not allowed`);
  }
}

/**
 * Converts plan steps to intents. Returns null if any step is not allowed
 * (the whole plan is discarded, never partially run).
 */
/** A step is accepted only if the command registry lets the AI propose that command. */
function stepToIntent(step: unknown): Intent {
  const intent = parseStep(step);
  const tool = (step as { tool: string }).tool;
  if (intentTypeForAiTool(tool) !== intent.type) {
    throw new PlanRejected(`tool "${tool.slice(0, 40)}" is not in the command registry`);
  }
  return intent;
}

export function planToIntents(steps: unknown): Intent[] | null {
  if (!Array.isArray(steps) || steps.length > MAX_STEPS) {
    return null;
  }
  try {
    return steps.map(stepToIntent);
  } catch {
    return null;
  }
}

/** True if any intent changes something on the PC. */
export function planNeedsConfirmation(intents: Intent[]): boolean {
  return intents.some(intent => !COMMAND_REGISTRY[intent.type].readOnly);
}

function quote(text: string, max = 60): string {
  const trimmed = text.length > max ? `${text.slice(0, max)}…` : text;
  return `"${trimmed}"`;
}

/** Plain-language description of one intent, for the confirmation message. */
export function describeIntent(intent: Intent): string {
  switch (intent.type) {
    case 'open_app': return `Open ${APP_LABELS[intent.app]}`;
    case 'close_app': return `Close ${APP_LABELS[intent.app]}`;
    case 'power': return `${POWER_LABELS[intent.command].ask[0].toUpperCase()}${POWER_LABELS[intent.command].ask.slice(1)} the PC`;
    case 'cleanup_temp': return 'Clean temporary files';
    case 'battery': return 'Check the battery';
    case 'cpu': return 'Check CPU usage';
    case 'temperature': return 'Check CPU temperature';
    case 'memory': return 'Check memory usage';
    case 'system_info': return 'Show system information';
    case 'connection': return 'Check the connection';
    case 'type_text': return `Type ${quote(intent.text)}`;
    case 'press_key': return `Press ${intent.key}`;
    case 'key_combo': return `Press ${intent.keys.join('+')}`;
    case 'mouse_move':
      return intent.x !== undefined ? `Move the mouse to ${intent.x}, ${intent.y}` : `Move the mouse by ${intent.dx ?? 0}, ${intent.dy ?? 0}`;
    case 'mouse_click': return `${intent.double ? 'Double-click' : 'Click'} the ${intent.button} mouse button`;
    case 'mouse_scroll': return `Scroll ${intent.direction} ${intent.amount}`;
    case 'list_drives': return 'List drives';
    case 'list_dir': return `List ${quote(intent.path)}`;
    case 'open_file': return `Open ${quote(intent.path)}`;
    case 'create_folder': return `Create folder ${quote(intent.name)} in ${quote(intent.path)}`;
    case 'rename_item': return `Rename ${quote(intent.path)} to ${quote(intent.newName)}`;
    case 'delete_item': return `Delete ${quote(intent.path)}`;
    case 'show_logs': return 'Show recent history';
    case 'allowed_roots': return 'Show the folders I can access';
    case 'device_info': return 'Show which PC this phone is connected to';
    case 'show_settings': return 'Show the Desktop Agent settings';
    case 'browser': return intent.action === 'go_to_tab' ? `Switch to browser tab ${intent.tab}` : `Browser: ${intent.action.replace(/_/g, ' ')}`;
    case 'close_file': return `Close ${quote(intent.path)}`;
    case 'list_apps': return 'List the open applications';
    case 'switch_app': return `Switch to ${(APP_LABELS as Record<string, string>)[intent.app] ?? quote(intent.app)}`;
    case 'search_files': return `Find files named ${quote(intent.query)}${intent.path ? ` in ${quote(intent.path)}` : ''}`;
    case 'copy_item': return `Copy ${quote(intent.path)} to ${quote(intent.destination)}`;
    case 'move_item': return `Move ${quote(intent.path)} to ${quote(intent.destination)}`;
    case 'open_website': return `Open the website ${quote(intent.url)}`;
    case 'web_search': return `Search the web for ${quote(intent.query)}`;
    case 'clipboard_read': return 'Show the PC clipboard text';
    case 'clipboard_clear': return 'Clear the PC clipboard';
    default: return intent.type;
  }
}
