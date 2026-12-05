/**
 * command-registry.ts
 * ---------------------------------------------------------------
 * The approved list of chat commands: for every Intent type, which
 * Desktop Agent route it uses, which phone method calls that route,
 * whether it needs the user's confirmation, and which local-AI tool
 * may propose it.
 *
 * This table is the command coverage matrix in code:
 * - The chat engine reads `confirm` to decide when to ask "yes/no" and
 *   when to get a server-issued confirmation token.
 * - The AI plan mapper (ai-plan.ts) only accepts tools listed here and
 *   reads `readOnly` to decide whether a plan needs the user's OK.
 * - Tests check that every client method exists on the phone and every
 *   route exists on the Desktop Agent (desktop-agent tests read this file).
 *
 * Adding a command means adding a row here; the compiler refuses an
 * Intent type without one.
 * ---------------------------------------------------------------
 */

import type { Intent } from '../chat-rules';

export type CommandDomain =
  | 'application' | 'file' | 'browser' | 'system' | 'clipboard'
  | 'input' | 'session' | 'chat' | 'context';

/**
 * none   - runs straight away.
 * chat   - the chat asks "yes/no" first (the laptop has no server-side check for it).
 * server - the chat asks "yes/no" AND sends a single-use confirmation token
 *          issued by the laptop (POST /confirm/challenge) for `operation`.
 */
export type ConfirmMode = 'none' | 'chat' | 'server';

export interface CommandSpec {
  domain: CommandDomain;
  /** Desktop Agent routes ("METHOD /path"); empty for commands handled on the phone. */
  endpoints: string[];
  /** Phone methods that call those routes ("agent.x" = DesktopAgentService, "keyboard.x" = KeyboardService). */
  clients: string[];
  /** Risk operation id on the laptop (confirmation.service.js OPERATION_RISK). */
  operation?: string;
  confirm: ConfirmMode;
  /** Only reads information; never changes anything on the PC. */
  readOnly: boolean;
  /** Tool id the local AI may use to propose this command. */
  aiTool?: string;
}

const KEY_COMBO_ROUTE = 'POST /input/keyboard/combination';
const KEY_PRESS_ROUTE = 'POST /input/keyboard/press';

export const COMMAND_REGISTRY: Readonly<Record<Intent['type'], CommandSpec>> = Object.freeze({
  // ---- Applications ------------------------------------------------------
  open_app: { domain: 'application', endpoints: ['POST /application'], clients: ['agent.openApplication'], operation: 'application.open', confirm: 'none', readOnly: false, aiTool: 'open_app' },
  close_app: { domain: 'application', endpoints: ['POST /application'], clients: ['agent.closeApplication'], operation: 'application.close', confirm: 'server', readOnly: false, aiTool: 'close_app' },
  need_app: { domain: 'application', endpoints: [], clients: [], confirm: 'none', readOnly: true },
  unknown_app: { domain: 'application', endpoints: [], clients: [], confirm: 'none', readOnly: true },

  // ---- Files ---------------------------------------------------------------
  list_drives: { domain: 'file', endpoints: ['GET /files/drives'], clients: ['agent.listDrives'], operation: 'files.drives', confirm: 'none', readOnly: true, aiTool: 'list_drives' },
  allowed_roots: { domain: 'file', endpoints: ['GET /files/allowed-roots'], clients: ['agent.getAllowedRoots'], confirm: 'none', readOnly: true, aiTool: 'allowed_roots' },
  list_dir: { domain: 'file', endpoints: ['GET /files/list'], clients: ['agent.listDirectory'], operation: 'files.list', confirm: 'none', readOnly: true, aiTool: 'list_dir' },
  open_file: { domain: 'file', endpoints: ['POST /files/open'], clients: ['agent.openFile'], operation: 'files.open', confirm: 'none', readOnly: false, aiTool: 'open_file' },
  close_file: { domain: 'file', endpoints: ['POST /files/close'], clients: ['agent.closeFile'], operation: 'files.close', confirm: 'server', readOnly: false },
  create_folder: { domain: 'file', endpoints: ['POST /files/folder'], clients: ['agent.createFolder'], operation: 'files.mkdir', confirm: 'none', readOnly: false, aiTool: 'create_folder' },
  rename_item: { domain: 'file', endpoints: ['POST /files/rename'], clients: ['agent.renameItem'], operation: 'files.rename', confirm: 'none', readOnly: false, aiTool: 'rename_item' },
  delete_item: { domain: 'file', endpoints: ['DELETE /files/item'], clients: ['agent.deleteItem'], operation: 'files.delete', confirm: 'server', readOnly: false, aiTool: 'delete_item' },

  search_files: { domain: 'file', endpoints: ['GET /files/search'], clients: ['agent.searchFiles'], operation: 'files.search', confirm: 'none', readOnly: true, aiTool: 'search_files' },
  copy_item: { domain: 'file', endpoints: ['POST /files/copy'], clients: ['agent.copyItem'], operation: 'files.copy', confirm: 'none', readOnly: false },
  move_item: { domain: 'file', endpoints: ['POST /files/move'], clients: ['agent.moveItem'], operation: 'files.move', confirm: 'server', readOnly: false },

  // ---- Running applications --------------------------------------------------
  list_apps: { domain: 'application', endpoints: ['GET /application/running'], clients: ['agent.getRunningApplications'], operation: 'application.list', confirm: 'none', readOnly: true, aiTool: 'list_apps' },
  switch_app: { domain: 'application', endpoints: ['POST /application/switch'], clients: ['agent.switchApplication'], operation: 'application.switch', confirm: 'none', readOnly: false, aiTool: 'switch_app' },

  // ---- Websites and web search (the laptop validates every address) -----
  // Not offered to the local AI: model output never becomes a web address.
  open_website: { domain: 'browser', endpoints: ['POST /browser/open'], clients: ['agent.openWebsite'], operation: 'browser.open', confirm: 'none', readOnly: false },
  web_search: { domain: 'browser', endpoints: ['POST /browser/search'], clients: ['agent.webSearch'], operation: 'browser.open', confirm: 'none', readOnly: false },

  // ---- Clipboard (explicit requests only; never offered to the local AI) ----
  // Reading only shows the text in this chat, but it is private, so it is
  // confirmed like a sensitive action and never kept in the saved chat history.
  clipboard_read: { domain: 'clipboard', endpoints: ['POST /clipboard/read'], clients: ['agent.readClipboard'], operation: 'clipboard.read', confirm: 'server', readOnly: false },
  clipboard_clear: { domain: 'clipboard', endpoints: ['POST /clipboard/clear'], clients: ['agent.clearClipboard'], operation: 'clipboard.clear', confirm: 'server', readOnly: false },

  // ---- Browser (fixed shortcuts to the window in front) -------------------
  browser:{ domain: 'browser', endpoints: [KEY_COMBO_ROUTE, KEY_PRESS_ROUTE], clients: ['keyboard.pressCombination', 'keyboard.pressKey'], operation: 'input.keyboard', confirm: 'none', readOnly: false, aiTool: 'browser' },

  // ---- System --------------------------------------------------------------
  power: { domain: 'system', endpoints: ['POST /system'], clients: ['agent.executeSystemCommand'], operation: 'system.power', confirm: 'server', readOnly: false, aiTool: 'power' },
  cleanup_temp: { domain: 'system', endpoints: ['POST /system/cleanup-temp'], clients: ['agent.cleanupTempFiles'], operation: 'system.cleanup_temp', confirm: 'server', readOnly: false, aiTool: 'cleanup_temp' },
  battery: { domain: 'system', endpoints: ['GET /system/info'], clients: ['agent.getSystemInfo'], operation: 'system.info', confirm: 'none', readOnly: true, aiTool: 'battery' },
  cpu: { domain: 'system', endpoints: ['GET /system/info'], clients: ['agent.getSystemInfo'], operation: 'system.info', confirm: 'none', readOnly: true, aiTool: 'cpu' },
  temperature: { domain: 'system', endpoints: ['GET /system/info'], clients: ['agent.getSystemInfo'], operation: 'system.info', confirm: 'none', readOnly: true, aiTool: 'temperature' },
  memory: { domain: 'system', endpoints: ['GET /system/info'], clients: ['agent.getSystemInfo'], operation: 'system.info', confirm: 'none', readOnly: true, aiTool: 'memory' },
  system_info: { domain: 'system', endpoints: ['GET /system/info'], clients: ['agent.getSystemInfo'], operation: 'system.info', confirm: 'none', readOnly: true, aiTool: 'system_info' },
  connection: { domain: 'system', endpoints: ['GET /system/info'], clients: ['agent.getSystemInfo'], operation: 'system.info', confirm: 'none', readOnly: true, aiTool: 'connection' },
  device_info: { domain: 'system', endpoints: ['GET /device', 'GET /system/info'], clients: ['agent.getDevice', 'agent.getSystemInfo'], confirm: 'none', readOnly: true, aiTool: 'device_info' },
  // Not offered to the local AI: settings stay out of AI plans (read-only here, changed only in the Desktop UI).
  show_settings: { domain: 'system', endpoints: ['GET /settings'], clients: ['agent.getSettings'], confirm: 'none', readOnly: true },

  // ---- Keyboard & mouse ----------------------------------------------------
  type_text: { domain: 'input', endpoints: ['POST /input/keyboard/type'], clients: ['keyboard.typeText'], operation: 'input.keyboard', confirm: 'none', readOnly: false, aiTool: 'type_text' },
  press_key: { domain: 'input', endpoints: [KEY_PRESS_ROUTE], clients: ['keyboard.pressKey'], operation: 'input.keyboard', confirm: 'none', readOnly: false, aiTool: 'press_key' },
  key_combo: { domain: 'input', endpoints: [KEY_COMBO_ROUTE], clients: ['keyboard.pressCombination'], operation: 'input.keyboard', confirm: 'none', readOnly: false, aiTool: 'key_combo' },
  mouse_move: { domain: 'input', endpoints: ['POST /input/mouse/move'], clients: ['agent.moveMouse'], operation: 'input.mouse', confirm: 'none', readOnly: false, aiTool: 'mouse_move' },
  mouse_click: { domain: 'input', endpoints: ['POST /input/mouse/click', 'POST /input/mouse/double-click'], clients: ['agent.clickMouse', 'agent.doubleClickMouse'], operation: 'input.mouse', confirm: 'none', readOnly: false, aiTool: 'mouse_click' },
  mouse_drag: { domain: 'input', endpoints: ['POST /input/mouse/drag'], clients: ['agent.dragMouse'], operation: 'input.mouse', confirm: 'none', readOnly: false },
  mouse_scroll: { domain: 'input', endpoints: ['POST /input/mouse/scroll'], clients: ['agent.scrollMouse'], operation: 'input.mouse', confirm: 'none', readOnly: false, aiTool: 'mouse_scroll' },

  // ---- Logs & session --------------------------------------------------------
  show_logs: { domain: 'session', endpoints: ['GET /logs'], clients: ['agent.getLogs'], operation: 'logs.read', confirm: 'none', readOnly: true, aiTool: 'show_logs' },
  clear_logs: { domain: 'session', endpoints: ['DELETE /logs'], clients: ['agent.clearLogs'], operation: 'logs.clear', confirm: 'server', readOnly: false },
  disconnect: { domain: 'session', endpoints: ['POST /pair/unpair'], clients: ['agent.disconnect'], confirm: 'chat', readOnly: false },

  // ---- Chat only (nothing is sent to the laptop) ---------------------------
  help: { domain: 'chat', endpoints: [], clients: [], confirm: 'none', readOnly: true },
  greeting: { domain: 'chat', endpoints: [], clients: [], confirm: 'none', readOnly: true },
  thanks: { domain: 'chat', endpoints: [], clients: [], confirm: 'none', readOnly: true },
  clear_chat: { domain: 'chat', endpoints: [], clients: [], confirm: 'none', readOnly: true },
  unknown: { domain: 'chat', endpoints: [], clients: [], confirm: 'none', readOnly: true },

  // A follow-up reference. It is first resolved to one of the commands above,
  // which then gets that command's own validation and confirmation.
  ref: { domain: 'context', endpoints: [], clients: [], confirm: 'none', readOnly: true }
});

export function commandSpec(type: Intent['type']): CommandSpec {
  return COMMAND_REGISTRY[type];
}

export function needsConfirmation(intent: Intent): boolean {
  return COMMAND_REGISTRY[intent.type].confirm !== 'none';
}

/** Intent type the AI tool maps to, or undefined if the AI may not propose it. */
export function intentTypeForAiTool(tool: string): Intent['type'] | undefined {
  const entry = (Object.entries(COMMAND_REGISTRY) as [Intent['type'], CommandSpec][])
    .find(([, spec]) => spec.aiTool === tool);
  return entry?.[0];
}
