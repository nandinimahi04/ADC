import { Injectable } from '@angular/core';

import { DesktopAgentService } from './desktop-agent.service';
import { KeyboardService } from './keyboard.service';
import {
  APP_LABELS,
  HELP_TEXT,
  Intent,
  POWER_LABELS,
  isNo,
  isYes,
  parseMessage
} from './chat-rules';
import {
  AiPlanResponse,
  describeIntent,
  planNeedsConfirmation,
  planToIntents
} from './ai-plan';

/** How long an AI plan waits for "yes" before it must be asked again. */
const AI_PLAN_CONFIRM_MS = 2 * 60 * 1000;
/** After the laptop reports AI unavailable, use rules only for this long. */
const AI_RETRY_AFTER_MS = 60 * 1000;

export type BotReplyType = 'info' | 'success' | 'error' | 'confirm';

export interface BotReply {
  text: string;
  type: BotReplyType;
}

export interface ChatResult {
  replies: BotReply[];
  clearChat?: boolean;
}

interface SystemInfoData {
  deviceName?: string;
  operatingSystem?: string;
  uptimeSeconds?: number;
  hasBattery?: boolean;
  batteryPercentage?: number | null;
  isCharging?: boolean | null;
  cpu?: {
    utilization?: number | null;
    temperature?: number | null;
    unit?: string;
  };
  memory?: {
    totalMB?: number;
    freeMB?: number;
    usedMB?: number;
  };
}

interface DriveEntry {
  name: string;
  path: string;
}

interface DirectoryItem {
  name: string;
  path: string;
  type: 'directory' | 'file';
  size?: number;
}

interface DesktopLogEntry {
  commandType: string;
  command: string;
  status: string;
  createdAt: string;
}

/**
 * Runs every intent recognized by chat-rules.ts against the Desktop Agent.
 * High-impact commands (power, closing apps, deleting files/folders, clearing logs,
 * disconnecting) always ask for confirmation first.
 */
@Injectable({
  providedIn: 'root'
})
export class ChatEngineService {

  /** Intents waiting for the user's yes / no. */
  private pending: Intent[] | null = null;
  /** Server-issued single-use confirmation token bound to pending[0]. */
  private pendingConfirmToken: string | undefined = undefined;
  private pendingConfirmExpiresAt = 0;
  /** True when pending holds a whole AI plan awaiting the user's OK. */
  private pendingIsAiPlan = false;
  /** Rule-based only until this time (AI was unavailable). */
  private aiUnavailableUntil = 0;

  constructor(
    private desktopAgent: DesktopAgentService,
    private keyboard: KeyboardService
  ) {}

  get hasPending(): boolean {
    return this.pending !== null;
  }

  async handle(input: string): Promise<ChatResult> {
    const text = input.trim();
    const prefix: BotReply[] = [];

    if (this.pending) {
      if (isYes(text)) {
        const list = this.pending;
        const confirmToken = this.pendingConfirmToken;
        const expiresAt = this.pendingConfirmExpiresAt;
        const isAiPlan = this.pendingIsAiPlan;
        this.pending = null;
        this.pendingConfirmToken = undefined;
        this.pendingConfirmExpiresAt = 0;
        this.pendingIsAiPlan = false;

        if (expiresAt > 0 && Date.now() >= expiresAt) {
          return {
            replies: [{
              text: 'That confirmation request expired. Please send the command again.',
              type: 'error'
            }]
          };
        }

        // An approved AI plan runs like typed commands: high-risk steps
        // still ask again and use a server-bound confirmation challenge.
        return isAiPlan ? this.run(list, false) : this.run(list, true, confirmToken);
      }

      if (isNo(text)) {
        this.pending = null;
        this.pendingConfirmToken = undefined;
        this.pendingConfirmExpiresAt = 0;
        this.pendingIsAiPlan = false;
        return { replies: [{ text: 'Okay, cancelled.', type: 'info' }] };
      }

      // User typed a new command -> drop the old confirmation request
      this.pending = null;
      this.pendingConfirmToken = undefined;
      this.pendingConfirmExpiresAt = 0;
      this.pendingIsAiPlan = false;
      prefix.push({ text: 'Previous action cancelled.', type: 'info' });
    } else if (isYes(text) || isNo(text)) {
      return { replies: [{ text: 'Nothing is waiting for confirmation right now.', type: 'info' }] };
    }

    const intents = parseMessage(text);

    // Rule-based parser first. Only when it does not understand the message,
    // ask the laptop's local AI (if enabled) for a plan.
    if (intents.length === 1 && intents[0].type === 'unknown') {
      const aiResult = await this.tryAiPlan(text);
      if (aiResult) {
        return { ...aiResult, replies: [...prefix, ...aiResult.replies] };
      }
    }

    const result = await this.run(intents, false);
    return { ...result, replies: [...prefix, ...result.replies] };
  }

  // ============================================================
  // LOCAL AI PLAN (optional)
  // ============================================================

  /**
   * Returns null to fall back to the rule-based reply (AI off, unreachable
   * or no usable plan). Never runs a plan that changes something without
   * the user's "yes".
   */
  private async tryAiPlan(text: string): Promise<ChatResult | null> {
    if (Date.now() < this.aiUnavailableUntil) {
      return null;
    }

    let plan: AiPlanResponse;
    try {
      plan = (await this.desktopAgent.requestAiPlan(text)) as AiPlanResponse;
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (/invalid plan/i.test(message)) {
        return {
          replies: [{ text: "The local AI suggested something I'm not allowed to run, so I ignored it. Try rephrasing, or type \"help\".", type: 'error' }]
        };
      }
      this.aiUnavailableUntil = Date.now() + AI_RETRY_AFTER_MS;
      return null;
    }

    const intents = planToIntents(plan?.steps);
    if (!intents) {
      return {
        replies: [{ text: "The local AI suggested something I'm not allowed to run, so I ignored it. Try rephrasing, or type \"help\".", type: 'error' }]
      };
    }

    const modelReply = typeof plan.reply === 'string' ? plan.reply.slice(0, 300) : '';
    if (intents.length === 0) {
      return modelReply ? { replies: [{ text: modelReply, type: 'info' }] } : null;
    }

    const attribution = plan.attribution ? ` (${plan.attribution})` : '';
    const steps = intents.map((intent, i) => `${i + 1}. ${describeIntent(intent)}`).join('\n');

    if (planNeedsConfirmation(intents)) {
      this.pending = intents;
      this.pendingConfirmToken = undefined;
      this.pendingConfirmExpiresAt = Date.now() + AI_PLAN_CONFIRM_MS;
      this.pendingIsAiPlan = true;
      return {
        replies: [{
          text: `Local AI plan${attribution}:\n${steps}\nRun these steps on your PC? Reply "yes" or "no".`,
          type: 'confirm'
        }]
      };
    }

    const result = await this.run(intents, false);
    return {
      ...result,
      replies: [{ text: `Local AI plan${attribution}:\n${steps}`, type: 'info' }, ...result.replies]
    };
  }

  // ============================================================
  // RUN INTENTS ONE BY ONE
  // ============================================================

  private confirmationChallengeSpec(intent: Intent): { operation: string; args: Record<string, unknown> } | null {
    switch (intent.type) {
      case 'power':
        return { operation: 'system.power', args: { command: intent.command } };
      case 'close_app':
        return { operation: 'application.close', args: { action: 'close', application: intent.app } };
      case 'close_file':
        return { operation: 'files.close', args: { path: intent.path.trim() } };
      case 'delete_item':
        return { operation: 'files.delete', args: { path: intent.path.trim() } };
      case 'clear_logs':
        return { operation: 'logs.clear', args: {} };
      default:
        return null;
    }
  }

  private confirmationPrompt(intent: Intent): string | null {
    switch (intent.type) {
      case 'power':
        return `Do you really want to ${POWER_LABELS[intent.command].ask} your PC? Reply "yes" or "no".`;
      case 'close_app':
        return `Close ${APP_LABELS[intent.app]} on your PC? Unsaved work could be lost. Reply "yes" or "no".`;
      case 'close_file':
        return `Close "${intent.path}" on your PC? Unsaved changes could be lost. Reply "yes" or "no".`;
      case 'delete_item':
        return `Permanently delete "${intent.path}" on your PC? Reply "yes" or "no".`;
      case 'clear_logs':
        return 'Clear all command history logs on your PC? Reply "yes" or "no".';
      case 'disconnect':
        return 'Disconnect this phone from your PC? You will need to scan a QR code to pair again. Reply "yes" or "no".';
      default:
        return null;
    }
  }

  private async run(intents: Intent[], skipFirstConfirm: boolean, firstConfirmToken?: string): Promise<ChatResult> {
    const replies: BotReply[] = [];
    let clearChat = false;

    for (let i = 0; i < intents.length; i++) {
      const intent = intents[i];
      const prompt = this.confirmationPrompt(intent);

      if (prompt && !(skipFirstConfirm && i === 0)) {
        const spec = this.confirmationChallengeSpec(intent);
        let challengeToken: string | undefined;
        let challengeExpiresAt = 0;

        if (spec) {
          try {
            const challenge = await this.desktopAgent.requestConfirmationChallenge(spec.operation, spec.args);
            challengeToken = challenge.confirmToken;
            challengeExpiresAt = new Date(challenge.expiresAt).getTime() || 0;
          } catch (error) {
            replies.push({
              text: `Couldn't prepare confirmation challenge. ${this.friendlyError(error)}`,
              type: 'error'
            });
            break;
          }
        }

        this.pending = intents.slice(i);
        this.pendingConfirmToken = challengeToken;
        this.pendingConfirmExpiresAt = challengeExpiresAt;
        replies.push({ text: prompt, type: 'confirm' });
        break;
      }

      if (intent.type === 'clear_chat') {
        clearChat = true;
      }

      const tokenForIntent = i === 0 ? firstConfirmToken : undefined;
      replies.push(...(await this.execute(intent, tokenForIntent)));
    }

    return { replies, clearChat };
  }

  private async execute(intent: Intent, confirmToken?: string): Promise<BotReply[]> {
    switch (intent.type) {

      case 'open_app': {
        const label = APP_LABELS[intent.app];
        try {
          await this.desktopAgent.openApplication(intent.app);
          return [{ text: `Opened ${label} on your PC.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't open ${label}. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'close_app': {
        const label = APP_LABELS[intent.app];
        try {
          const response = await this.desktopAgent.closeApplication(intent.app, confirmToken);
          return [{ text: response.message || `Closed ${label} on your PC.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't close ${label}. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'power': {
        try {
          await this.desktopAgent.executeSystemCommand(intent.command, confirmToken);
          return [{ text: POWER_LABELS[intent.command].done, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't ${POWER_LABELS[intent.command].ask} the PC. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'cleanup_temp': {
        try {
          const res = await this.desktopAgent.cleanupTempFiles();
          const data = res.data as { message?: string } | undefined;
          return [{ text: data?.message || res.message || 'Temporary files cleaned.', type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't clean temp files. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'battery': {
        try {
          const data = await this.getInfo();
          if (!data.hasBattery) {
            return [{ text: 'This PC has no battery (it is probably a desktop).', type: 'info' }];
          }
          const level = typeof data.batteryPercentage === 'number' ? `${data.batteryPercentage}%` : 'unknown';
          const charging = data.isCharging === true ? ' and charging' : data.isCharging === false ? ' (not charging)' : '';
          return [{ text: `Battery is ${level}${charging}.`, type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't read the battery. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'cpu': {
        try {
          const data = await this.getInfo();
          const util = data.cpu?.utilization;
          if (typeof util !== 'number') {
            return [{ text: 'CPU utilization is currently unavailable.', type: 'info' }];
          }
          const temp = typeof data.cpu?.temperature === 'number'
            ? ` (Temperature: ${data.cpu.temperature}${data.cpu.unit || '°C'})`
            : '';
          return [{ text: `CPU usage is ${util}%${temp}.`, type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't read CPU usage. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'temperature': {
        try {
          const data = await this.getInfo();
          const temp = data.cpu?.temperature;
          if (typeof temp !== 'number') {
            return [{ text: 'Temperature sensor is not available or requires administrator access on this PC.', type: 'info' }];
          }
          return [{ text: `CPU temperature is ${temp}${data.cpu?.unit || '°C'}.`, type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't read temperature. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'memory': {
        try {
          const data = await this.getInfo();
          const mem = data.memory;
          if (!mem || typeof mem.totalMB !== 'number') {
            return [{ text: 'Memory info is unavailable.', type: 'info' }];
          }
          const usedGB = ((mem.usedMB ?? 0) / 1024).toFixed(1);
          const totalGB = (mem.totalMB / 1024).toFixed(1);
          const freeGB = ((mem.freeMB ?? 0) / 1024).toFixed(1);
          return [{ text: `RAM usage: ${usedGB} GB / ${totalGB} GB (${freeGB} GB free).`, type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't read memory usage. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'system_info': {
        try {
          const data = await this.getInfo();
          const lines = [
            `Device: ${data.deviceName || 'Unknown'}`,
            `OS: ${data.operatingSystem || 'Unknown'}`
          ];
          if (typeof data.cpu?.utilization === 'number') {
            const tempStr = typeof data.cpu.temperature === 'number'
              ? `, ${data.cpu.temperature}${data.cpu.unit || '°C'}`
              : '';
            lines.push(`CPU: ${data.cpu.utilization}%${tempStr}`);
          }
          if (data.memory && typeof data.memory.totalMB === 'number') {
            const usedGB = ((data.memory.usedMB ?? 0) / 1024).toFixed(1);
            const totalGB = (data.memory.totalMB / 1024).toFixed(1);
            lines.push(`RAM: ${usedGB} GB / ${totalGB} GB`);
          }
          if (data.hasBattery) {
            const level = typeof data.batteryPercentage === 'number' ? `${data.batteryPercentage}%` : 'unknown';
            lines.push(`Battery: ${level}${data.isCharging ? ' (charging)' : ''}`);
          }
          return [{ text: lines.join('\n'), type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't read system info. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'connection': {
        try {
          const data = await this.getInfo();
          return [{ text: `Yes, you're connected to ${data.deviceName || 'your PC'}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Not connected. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'type_text': {
        try {
          await this.keyboard.typeText(intent.text);
          return [{ text: `Typed "${intent.text}" on your PC.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't type text. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'press_key': {
        try {
          await this.keyboard.pressKey(intent.key);
          return [{ text: `Pressed ${intent.label || intent.key} on your PC.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't press ${intent.label || intent.key}. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'key_combo': {
        try {
          await this.keyboard.pressCombination(intent.keys);
          return [{ text: `Executed ${intent.label || intent.keys.join(' + ')} on your PC.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't run shortcut. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'mouse_move': {
        try {
          const res = await this.desktopAgent.moveMouse({
            x: intent.x,
            y: intent.y,
            dx: intent.dx,
            dy: intent.dy
          });
          const data = res.data as { x?: number; y?: number } | undefined;
          return [{
            text: `Moved mouse to (${data?.x ?? intent.x ?? '?'}, ${data?.y ?? intent.y ?? '?'}).`,
            type: 'success'
          }];
        } catch (error) {
          return [{ text: `Couldn't move mouse. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'mouse_click': {
        try {
          const payload = { button: intent.button, x: intent.x, y: intent.y };
          if (intent.double) {
            await this.desktopAgent.doubleClickMouse(payload);
            return [{ text: 'Double-clicked on your PC.', type: 'success' }];
          }
          await this.desktopAgent.clickMouse(payload);
          return [{ text: `Executed ${intent.button} click on your PC.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't click mouse. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'mouse_drag': {
        try {
          await this.desktopAgent.dragMouse({
            fromX: intent.fromX,
            fromY: intent.fromY,
            toX: intent.toX,
            toY: intent.toY,
            dx: intent.dx,
            dy: intent.dy,
            button: intent.button
          });
          return [{ text: 'Mouse drag completed on your PC.', type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't drag mouse. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'mouse_scroll': {
        try {
          await this.desktopAgent.scrollMouse({
            direction: intent.direction,
            amount: intent.amount
          });
          return [{ text: `Scrolled ${intent.direction} (${intent.amount}) on your PC.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't scroll mouse. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'list_drives': {
        try {
          const res = await this.desktopAgent.listDrives();
          const data = res.data as { drives?: DriveEntry[] } | undefined;
          const drives = data?.drives ?? [];
          if (drives.length === 0) {
            return [{ text: 'No drives found.', type: 'info' }];
          }
          return [{
            text: `Available drives: ${drives.map(d => d.path).join(', ')}`,
            type: 'info'
          }];
        } catch (error) {
          return [{ text: `Couldn't list drives. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'list_dir': {
        try {
          const res = await this.desktopAgent.listDirectory(intent.path);
          const data = res.data as { path?: string; items?: DirectoryItem[] } | undefined;
          const items = data?.items ?? [];
          if (items.length === 0) {
            return [{ text: `${data?.path || intent.path} is empty.`, type: 'info' }];
          }
          const preview = items.slice(0, 15).map(item =>
            `${item.type === 'directory' ? '[Folder]' : '[File]'} ${item.name}`
          );
          const extra = items.length > 15 ? `\n...and ${items.length - 15} more items.` : '';
          return [{
            text: `Contents of ${data?.path || intent.path}:\n${preview.join('\n')}${extra}`,
            type: 'info'
          }];
        } catch (error) {
          return [{ text: `Couldn't list "${intent.path}". ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'open_file': {
        try {
          const res = await this.desktopAgent.openFile(intent.path);
          return [{ text: res.message || `Opened ${intent.path}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't open file. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'close_file': {
        try {
          const res = await this.desktopAgent.closeFile(intent.path, confirmToken);
          return [{ text: res.message || `Closed ${intent.path}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't close file. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'create_folder': {
        try {
          const res = await this.desktopAgent.createFolder(intent.path, intent.name);
          return [{ text: res.message || `Created folder ${intent.name}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't create folder. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'rename_item': {
        try {
          const res = await this.desktopAgent.renameItem(intent.path, intent.newName);
          return [{ text: res.message || `Renamed to ${intent.newName}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't rename item. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'delete_item': {
        try {
          const res = await this.desktopAgent.deleteItem(intent.path, confirmToken);
          return [{ text: res.message || `Deleted ${intent.path}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't delete item. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'show_logs': {
        try {
          const res = await this.desktopAgent.getLogs(intent.limit ?? 10);
          const data = res.data as { logs?: DesktopLogEntry[] } | undefined;
          const logs = data?.logs ?? [];
          if (logs.length === 0) {
            return [{ text: 'No command logs recorded on your PC yet.', type: 'info' }];
          }
          const lines = logs.map(l => `• [${l.status}] ${l.commandType}: ${l.command}`);
          return [{ text: `Recent PC commands:\n${lines.join('\n')}`, type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't fetch logs. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'clear_logs': {
        try {
          await this.desktopAgent.clearLogs(confirmToken);
          return [{ text: 'Desktop command logs cleared.', type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't clear logs. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'disconnect': {
        try {
          await this.desktopAgent.disconnect();
          return [{ text: 'Disconnected from your PC.', type: 'success' }];
        } catch (error) {
          return [{ text: `Disconnected locally (${this.friendlyError(error)}).`, type: 'info' }];
        }
      }

      case 'help':
        return [{ text: HELP_TEXT, type: 'info' }];

      case 'greeting':
        return [{
          text: 'Hi! I can run any PC command — open/close apps, power controls, typing & shortcuts, mouse actions, file management, and system status. Type "help" to see examples.',
          type: 'info'
        }];

      case 'thanks':
        return [{ text: "You're welcome!", type: 'info' }];

      case 'clear_chat':
        return [{ text: 'Chat cleared.', type: 'info' }];

      case 'need_app':
        return [{
          text: 'Which app should I open? I support Chrome, Edge, Firefox, Notepad, VS Code, and Calculator.',
          type: 'info'
        }];

      case 'unknown_app':
        return [{
          text: `I can't open "${intent.name}" yet. I support Chrome, Edge, Firefox, Notepad, VS Code, and Calculator.`,
          type: 'info'
        }];

      default:
        return [{
          text: `Sorry, I didn't understand "${intent.text}". Try "open Chrome", "type Hello", "scroll down", "list drives", "system info", or "help".`,
          type: 'info'
        }];
    }
  }

  // ============================================================
  // HELPERS
  // ============================================================

  private async getInfo(): Promise<SystemInfoData> {
    const response = await this.desktopAgent.getSystemInfo();
    return (response.data ?? {}) as SystemInfoData;
  }

  private friendlyError(error: unknown): string {
    const message = error instanceof Error ? error.message : '';

    if (!message || /failed to fetch|networkerror|load failed/i.test(message)) {
      return "I can't reach your PC. Make sure the desktop agent is running and both devices are on the same Wi-Fi.";
    }
    return message;
  }
}
