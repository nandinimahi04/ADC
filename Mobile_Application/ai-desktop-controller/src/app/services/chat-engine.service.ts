import { Injectable } from '@angular/core';

import { DesktopAgentService } from './desktop-agent.service';
import { KeyboardService } from './keyboard.service';
import {
  APP_LABELS,
  AppName,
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
import { COMMAND_REGISTRY, needsConfirmation } from './chat/command-registry';
import { ConversationContext, ListedItem, Subject } from './chat/conversation-context';
import { Choice, ContextResolver } from './chat/context-resolver';
import { browserShortcut } from './chat/rules/browser.rules';
import {
  baseName,
  checkItemName,
  checkWindowsPath,
  normalizeWindowsPath,
  parentPath,
  parseChoiceNumber
} from './chat/validation';

/** How long a "which one did you mean?" question stays open. */
const CHOICE_TTL_MS = 2 * 60 * 1000;
const LIST_PREVIEW = 15;
const BROWSERS = new Set(['chrome', 'edge', 'firefox']);
const SEARCH_TEXT_INVALID = /[\u0000-\u001f\\/:*?"<>|]/;
const PROCESS_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** How long an AI plan waits for "yes" before it must be asked again. */
const AI_PLAN_CONFIRM_MS = 2 * 60 * 1000;
/** After the laptop reports AI unavailable, use rules only for this long. */
const AI_RETRY_AFTER_MS = 60 * 1000;

export type BotReplyType = 'info' | 'success' | 'error' | 'confirm';

export interface BotReply {
  text: string;
  type: BotReplyType;
  /** Private text (for example the PC clipboard): shown once, never saved in the chat history. */
  sensitive?: boolean;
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

  /** Short-lived memory for follow-ups ("close it", "open the second one"). */
  readonly context = new ConversationContext();
  private readonly resolver: ContextResolver;
  /** Open "which one did you mean?" question and the commands that follow it. */
  private pendingChoice: { choices: Choice[]; rest: Intent[]; expiresAt: number } | null = null;

  constructor(
    private desktopAgent: DesktopAgentService,
    private keyboard: KeyboardService
  ) {
    this.resolver = new ContextResolver(this.context, async () => {
      const res = await this.desktopAgent.getAllowedRoots();
      const roots = (res.data as { roots?: unknown } | undefined)?.roots;
      return Array.isArray(roots) ? roots.filter((r): r is string => typeof r === 'string') : [];
    });
  }

  get hasPending(): boolean {
    return this.pending !== null || this.pendingChoice !== null;
  }

  async handle(input: string): Promise<ChatResult> {
    const text = input.trim();
    const prefix: BotReply[] = [];
    this.context.nextTurn();

    if (this.pendingChoice) {
      const pendingChoice = this.pendingChoice;
      this.pendingChoice = null;
      if (Date.now() >= pendingChoice.expiresAt) {
        prefix.push({ text: 'That question expired.', type: 'info' });
      } else if (isNo(text)) {
        return { replies: [{ text: 'Okay, cancelled.', type: 'info' }] };
      } else {
        const chosen = this.pickChoice(text, pendingChoice.choices);
        if (chosen) {
          // The chosen command runs like a typed one: validation and confirmation still apply.
          return this.run([chosen.intent, ...pendingChoice.rest], false);
        }
        prefix.push({ text: 'Previous question cancelled.', type: 'info' });
      }
    }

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

  /** Operation and arguments for the laptop's confirmation challenge (commands with confirm: 'server'). */
  private confirmationChallengeSpec(intent: Intent): { operation: string; args: Record<string, unknown> } | null {
    const spec = COMMAND_REGISTRY[intent.type];
    if (spec.confirm !== 'server' || !spec.operation) {
      return null;
    }
    switch (intent.type) {
      case 'power':
        return { operation: spec.operation, args: { command: intent.command } };
      case 'close_app':
        return { operation: spec.operation, args: { action: 'close', application: intent.app } };
      case 'close_file':
      case 'delete_item':
        return { operation: spec.operation, args: { path: intent.path.trim() } };
      case 'move_item':
        return { operation: spec.operation, args: { path: intent.path.trim(), destination: intent.destination.trim() } };
      default:
        return { operation: spec.operation, args: {} };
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
      case 'cleanup_temp':
        return 'Delete temporary files on your PC? Files that are in use are skipped. Reply "yes" or "no".';
      case 'move_item':
        return `Move "${intent.path}" into the folder "${intent.destination}" on your PC? Reply "yes" or "no".`;
      case 'clipboard_read':
        return 'Show the text that is on your PC\'s clipboard here? It can contain passwords or other private text. ' +
          'It is shown once and not saved in this chat. Reply "yes" or "no".';
      case 'clipboard_clear':
        return 'Clear the clipboard on your PC? Whatever was copied there will be gone. Reply "yes" or "no".';
      case 'disconnect':
        return 'Disconnect this phone from your PC? You will need to scan a QR code to pair again. Reply "yes" or "no".';
      default:
        return needsConfirmation(intent) ? `Run "${describeIntent(intent)}" on your PC? Reply "yes" or "no".` : null;
    }
  }

  /** Phone-side checks before anything is sent; the laptop checks everything again. */
  private validationError(intent: Intent): string | null {
    switch (intent.type) {
      case 'list_dir':
      case 'open_file':
      case 'close_file':
      case 'delete_item':
        return checkWindowsPath(intent.path);
      case 'create_folder':
        return checkWindowsPath(intent.path) ?? checkItemName(intent.name);
      case 'rename_item':
        return checkWindowsPath(intent.path) ?? checkItemName(intent.newName);
      case 'copy_item':
      case 'move_item':
        if (intent.path.toLowerCase() === intent.destination.toLowerCase()) {
          return 'The item and the destination folder are the same.';
        }
        return checkWindowsPath(intent.path) ?? checkWindowsPath(intent.destination);
      case 'search_files':
        if (!intent.query.trim() || intent.query.trim().length > 100 || SEARCH_TEXT_INVALID.test(intent.query)) {
          return 'Search text must be 1 to 100 characters, without \\ / : * ? " < > |.';
        }
        return intent.path ? checkWindowsPath(intent.path) : null;
      case 'open_website':
        return !intent.url.trim() || intent.url.length > 2048 || /[\s\u0000-\u001f]/.test(intent.url)
          ? 'That does not look like a website address.'
          : null;
      case 'web_search':
        return !intent.query.trim() || intent.query.length > 300 ? 'Search text must be 1 to 300 characters.' : null;
      case 'switch_app':
        return PROCESS_NAME.test(intent.app) ? null : `"${intent.app}" is not an application name I can switch to.`;
      case 'browser':
        return browserShortcut(intent.action, intent.tab)
          ? null
          : 'I can switch straight to tabs 1 to 8. Say "last tab" for the last one, or "next tab".';
      default:
        return null;
    }
  }

  /** Same command with paths written the standard way (C:\\Folder\\file). */
  private normalized(intent: Intent): Intent {
    switch (intent.type) {
      case 'list_dir':
      case 'open_file':
      case 'close_file':
      case 'delete_item':
      case 'create_folder':
      case 'rename_item':
        return { ...intent, path: normalizeWindowsPath(intent.path) };
      case 'copy_item':
      case 'move_item':
        return { ...intent, path: normalizeWindowsPath(intent.path), destination: normalizeWindowsPath(intent.destination) };
      case 'search_files':
        return intent.path ? { ...intent, query: intent.query.trim(), path: normalizeWindowsPath(intent.path) } : { ...intent, query: intent.query.trim() };
      default:
        return intent;
    }
  }

  private pickChoice(text: string, choices: Choice[]): Choice | null {
    const number = parseChoiceNumber(text);
    if (number !== null) {
      return choices[number - 1] ?? null;
    }
    const wanted = text.trim().toLowerCase().replace(/^the\s+/, '');
    const exact = choices.filter(c => c.label.toLowerCase() === wanted || baseName(c.label).toLowerCase() === wanted);
    return exact.length === 1 ? exact[0] : null;
  }

  private async run(intents: Intent[], skipFirstConfirm: boolean, firstConfirmToken?: string): Promise<ChatResult> {
    const replies: BotReply[] = [];
    let clearChat = false;
    intents = [...intents];

    for (let i = 0; i < intents.length; i++) {
      let intent = intents[i];

      // Follow-ups become ordinary commands first, then get the checks below.
      if (intent.type === 'ref') {
        const resolution = await this.resolver.resolve(intent);
        if (resolution.kind === 'error') {
          replies.push({ text: resolution.text, type: 'info' });
          break;
        }
        if (resolution.kind === 'choose') {
          this.pendingChoice = {
            choices: resolution.choices,
            rest: intents.slice(i + 1),
            expiresAt: Date.now() + CHOICE_TTL_MS
          };
          const options = resolution.choices.map((c, n) => `${n + 1}. ${c.label}`).join('\n');
          replies.push({ text: `${resolution.question}\n${options}\nReply with a number, or "cancel".`, type: 'confirm' });
          break;
        }
        intent = resolution.intent;
      }

      intent = this.normalized(intent);
      intents[i] = intent;

      const invalid = this.validationError(intent);
      if (invalid) {
        replies.push({ text: invalid, type: 'error' });
        break;
      }

      const prompt = needsConfirmation(intent) ? this.confirmationPrompt(intent) : null;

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
          this.context.rememberSubjects([{ kind: 'app', app: intent.app }], false);
          if (BROWSERS.has(intent.app)) this.context.rememberBrowser(intent.app);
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
          const res = await this.desktopAgent.cleanupTempFiles(confirmToken);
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
          const folder = typeof data?.path === 'string' && data.path ? data.path : intent.path;
          this.context.rememberListing({ path: folder, items: items.map(toListedItem) });
          this.context.rememberSubjects([{ kind: 'folder', path: folder, listed: true }], false);
          if (items.length === 0) {
            return [{ text: `${folder} is empty.`, type: 'info' }];
          }
          // Numbered so the user can say "open 2" or "delete the third one".
          const preview = items.slice(0, LIST_PREVIEW).map((item, n) =>
            `${n + 1}. ${item.type === 'directory' ? '[Folder]' : '[File]'} ${item.name}`
          );
          const extra = items.length > LIST_PREVIEW ? `\n...and ${items.length - LIST_PREVIEW} more items.` : '';
          return [{
            text: `Contents of ${folder}:\n${preview.join('\n')}${extra}\nSay "open 2" to open an item.`,
            type: 'info'
          }];
        } catch (error) {
          return [{ text: `Couldn't list "${intent.path}". ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'open_file': {
        try {
          const res = await this.desktopAgent.openFile(intent.path);
          this.context.rememberSubjects([{ kind: 'file', path: resultPath(res, intent.path) }], false);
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
          this.context.rememberSubjects([{ kind: 'folder', path: resultPath(res, `${intent.path}\\${intent.name}`) }], false);
          return [{ text: res.message || `Created folder ${intent.name}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't create folder. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'rename_item': {
        try {
          const res = await this.desktopAgent.renameItem(intent.path, intent.newName);
          const renamedTo = resultPath(res, `${parentPath(intent.path) ?? ''}\\${intent.newName}`);
          const renamed = this.renamedSubject(intent.path, renamedTo);
          this.context.forgetPath(intent.path);
          this.context.rememberSubjects([renamed], false);
          return [{ text: res.message || `Renamed to ${intent.newName}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't rename item. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'delete_item': {
        try {
          const res = await this.desktopAgent.deleteItem(intent.path, confirmToken);
          this.context.forgetPath(intent.path);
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
        this.context.clear();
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
        this.context.clear();
        return [{ text: 'Chat cleared.', type: 'info' }];

      case 'browser': {
        const shortcut = browserShortcut(intent.action, intent.tab);
        if (!shortcut) {
          return [{ text: 'That tab cannot be selected directly.', type: 'error' }];
        }
        try {
          if (shortcut.keys.length === 1) {
            await this.keyboard.pressKey(shortcut.keys[0]);
          } else {
            await this.keyboard.pressCombination(shortcut.keys);
          }
          const where = this.context.lastBrowser ? '' : ' (sent to the window in front)';
          return [{ text: `${shortcut.label}${where}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't do "${shortcut.label}". ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'allowed_roots': {
        try {
          const res = await this.desktopAgent.getAllowedRoots();
          const roots = ((res.data as { roots?: unknown } | undefined)?.roots ?? []) as unknown[];
          const list = roots.filter((r): r is string => typeof r === 'string');
          if (list.length === 0) {
            return [{ text: 'No folders are shared with this phone yet. They can be added in the Desktop UI settings.', type: 'info' }];
          }
          return [{ text: `I can access these folders on your PC:\n${list.map(r => `• ${r}`).join('\n')}`, type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't get the allowed folders. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'device_info': {
        try {
          const [deviceRes, info] = await Promise.all([this.desktopAgent.getDevice(), this.getInfo()]);
          const device = (deviceRes.data as { device?: { deviceName?: string; pairedAt?: string } | null } | undefined)?.device;
          const lines = [`Connected to ${info.deviceName || 'your PC'}${info.operatingSystem ? ` (${info.operatingSystem})` : ''}.`];
          if (device?.deviceName) {
            const since = device.pairedAt ? new Date(device.pairedAt) : null;
            const sinceText = since && !isNaN(since.getTime()) ? `, paired on ${since.toLocaleDateString()}` : '';
            lines.push(`This phone is registered as "${device.deviceName}"${sinceText}.`);
          }
          return [{ text: lines.join('\n'), type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't read device information. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'show_settings': {
        try {
          const res = await this.desktopAgent.getSettings();
          const settings = (res.data as { settings?: Record<string, unknown> } | undefined)?.settings ?? {};
          const folders = Array.isArray(settings['allowedDirectories'])
            ? (settings['allowedDirectories'] as unknown[]).filter((f): f is string => typeof f === 'string')
            : [];
          const lines = [
            'Desktop Agent settings:',
            `• Name: ${String(settings['agentName'] ?? 'unknown')}`,
            `• Keeps the last ${String(settings['logRetention'] ?? '?')} log entries`,
            `• Starts with Windows: ${String(settings['autoStart']) === 'true' ? 'yes' : 'no'}`,
            `• Allowed folders: ${folders.length ? folders.join(', ') : 'none'}`,
            'To change settings, use the Desktop UI on your PC.'
          ];
          return [{ text: lines.join('\n'), type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't read the settings. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'search_files': {
        try {
          const res = await this.desktopAgent.searchFiles(intent.query, intent.path);
          const data = res.data as { items?: DirectoryItem[]; truncated?: boolean } | undefined;
          const items = data?.items ?? [];
          const where = intent.path ? ` in ${intent.path}` : ' in the folders I can access';
          if (items.length === 0) {
            return [{ text: `No files or folders named like "${intent.query}"${where}.`, type: 'info' }];
          }
          this.context.rememberListing({ path: `search results for "${intent.query}"`, items: items.map(toListedItem), search: true });
          const preview = items.slice(0, LIST_PREVIEW).map((item, n) =>
            `${n + 1}. ${item.type === 'directory' ? '[Folder]' : '[File]'} ${item.path}`
          );
          const extra = items.length > LIST_PREVIEW ? `\n...and ${items.length - LIST_PREVIEW} more.` : '';
          const more = data?.truncated ? '\n(Search stopped early; add a folder, e.g. "find budget in downloads".)' : '';
          return [{
            text: `Found ${items.length} match(es) for "${intent.query}"${where}:\n${preview.join('\n')}${extra}${more}\nSay "open 1" to open one.`,
            type: 'info'
          }];
        } catch (error) {
          return [{ text: `Couldn't search files. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'copy_item': {
        try {
          const res = await this.desktopAgent.copyItem(intent.path, intent.destination);
          this.context.rememberSubjects([{ kind: 'file', path: resultPath(res, `${intent.destination}\\${baseName(intent.path)}`) }], false);
          return [{ text: res.message || `Copied to ${intent.destination}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't copy. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'move_item': {
        try {
          const res = await this.desktopAgent.moveItem(intent.path, intent.destination, confirmToken);
          const movedTo = resultPath(res, `${intent.destination}\\${baseName(intent.path)}`);
          const moved = this.renamedSubject(intent.path, movedTo);
          this.context.forgetPath(intent.path);
          this.context.rememberSubjects([moved], false);
          return [{ text: res.message || `Moved to ${intent.destination}.`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't move. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'open_website': {
        try {
          const res = await this.desktopAgent.openWebsite(intent.url, intent.browser);
          const browser = (res.data as { browser?: string } | undefined)?.browser;
          if (browser && BROWSERS.has(browser)) {
            this.context.rememberBrowser(browser as AppName);
            this.context.rememberSubjects([{ kind: 'app', app: browser as AppName }], true);
          }
          return [{ text: res.message || 'Opened the website.', type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't open the website. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'web_search': {
        try {
          const res = await this.desktopAgent.webSearch(intent.query, intent.engine, intent.browser);
          const browser = (res.data as { browser?: string } | undefined)?.browser;
          if (browser && BROWSERS.has(browser)) {
            this.context.rememberBrowser(browser as AppName);
            this.context.rememberSubjects([{ kind: 'app', app: browser as AppName }], true);
          }
          return [{ text: `Searching the web for "${intent.query}".`, type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't start the web search. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'list_apps': {
        try {
          const res = await this.desktopAgent.getRunningApplications();
          const apps = ((res.data as { applications?: RunningApp[] } | undefined)?.applications ?? []);
          if (apps.length === 0) {
            return [{ text: 'No application windows are open on your PC.', type: 'info' }];
          }
          const lines = apps.slice(0, 20).map((app, n) =>
            `${n + 1}. ${app.name}${app.windows > 1 ? ` (${app.windows} windows)` : ''}`
          );
          return [{ text: `Open on your PC:\n${lines.join('\n')}\nSay "switch to <name>" to bring one to the front.`, type: 'info' }];
        } catch (error) {
          return [{ text: `Couldn't list open applications. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'switch_app': {
        try {
          const res = await this.desktopAgent.switchApplication(intent.app);
          if (intent.app in APP_LABELS) {
            this.context.rememberSubjects([{ kind: 'app', app: intent.app as AppName }], true);
          }
          return [{ text: res.message || 'Switched.', type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't switch. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'clipboard_read': {
        try {
          const res = await this.desktopAgent.readClipboard(confirmToken);
          const data = res.data as { text?: unknown; length?: unknown; truncated?: unknown } | undefined;
          const text = typeof data?.text === 'string' ? data.text : '';
          if (!text) {
            return [{ text: 'The clipboard on your PC is empty (or holds no text).', type: 'info', sensitive: true }];
          }
          const note = data?.truncated === true ? `\n(Showing the first ${text.length} of ${Number(data?.length) || '?'} characters.)` : '';
          // Shown as plain text only: clipboard text is data, never a command.
          return [{ text: `Clipboard text on your PC (not saved in this chat):\n${text}${note}`, type: 'info', sensitive: true }];
        } catch (error) {
          return [{ text: `Couldn't read the clipboard. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'clipboard_clear': {
        try {
          const res = await this.desktopAgent.clearClipboard(confirmToken);
          return [{ text: res.message || 'Clipboard cleared.', type: 'success' }];
        } catch (error) {
          return [{ text: `Couldn't clear the clipboard. ${this.friendlyError(error)}`, type: 'error' }];
        }
      }

      case 'ref':
        // Always resolved in run() before execution.
        return [{ text: "I'm not sure what that refers to. Please name it.", type: 'info' }];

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

  /** File or folder after a rename, based on what the last listing said it was. */
  private renamedSubject(oldPath: string, newPath: string): Subject {
    const item = this.context.lastListing?.items.find(i => i.path.toLowerCase() === oldPath.toLowerCase());
    const subjects = this.context.lastSubjects;
    const wasFolder = item ? item.type === 'directory'
      : subjects.some(s => s.kind === 'folder' && s.path.toLowerCase() === oldPath.toLowerCase());
    return wasFolder ? { kind: 'folder', path: newPath } : { kind: 'file', path: newPath };
  }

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

interface RunningApp {
  name: string;
  windows: number;
}

function toListedItem(item: DirectoryItem): ListedItem {
  return { name: String(item.name), path: String(item.path), type: item.type === 'directory' ? 'directory' : 'file' };
}

/** The path the laptop reported (data.path), or the fallback. */
function resultPath(res: { data?: unknown }, fallback: string): string {
  const path = (res.data as { path?: unknown } | undefined)?.path;
  return typeof path === 'string' && path ? path : normalizeWindowsPath(fallback);
}
