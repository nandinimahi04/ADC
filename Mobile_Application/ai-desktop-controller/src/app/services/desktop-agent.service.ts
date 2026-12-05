import { Injectable } from '@angular/core';
import { PairedDevicesService } from './paired-devices.service';
import { HistoryService } from './history.service';
import { SecureStorageService, StoredDesktopAuth } from './secure-storage.service';
import { PinnedTransportService } from './pinned-transport.service';

export interface DesktopResponse {
  success: boolean;
  message: string;
  data?: unknown;
}

export interface ConfirmationChallenge {
  challengeId: string;
  confirmToken: string;
  operation: string;
  riskLevel: string;
  argsHash: string;
  expiresAt: string;
}

export interface PairingStatusResponse {
  success: boolean;
  message?: string;
  data?: {
    status: string;
    paired: boolean;
    authenticated?: boolean;
    device?: {
      deviceId: string;
      deviceName: string;
      pairedAt?: string;
      lastSeenAt?: string;
      status?: string;
    } | null;
    expiresAt?: string | null;
  };
}

interface PairedDevice {
  deviceId: string;
  deviceName: string;
  ipAddress: string;
  port: number;
  protocol?: 'http' | 'https';
  certFingerprint?: string | null;
}

type DesktopAuthentication = StoredDesktopAuth;

@Injectable({
  providedIn: 'root'
})
export class DesktopAgentService {

  private readonly TOKEN_REFRESH_WINDOW_MS = 60 * 60 * 1000;
  private refreshInFlight: Promise<DesktopAuthentication | null> | null = null;

  constructor(
    private pairedDevices: PairedDevicesService,
    private history: HistoryService,
    private secureStorage: SecureStorageService,
    private transport: PinnedTransportService
  ) {}

  // ============================================================
  // LOCAL PAIRING DATA
  // ============================================================

  private getPairedDevice(): PairedDevice {
    const stored = localStorage.getItem('paired_device');

    if (!stored) {
      throw new Error('No paired desktop found.');
    }

    return JSON.parse(stored) as PairedDevice;
  }

  private async getAuthentication(allowRefresh = true): Promise<DesktopAuthentication> {
    const device = this.getPairedDevice();
    const auth = await this.secureStorage.getDeviceAuth(device.deviceId);

    if (!auth?.accessToken) {
      throw new Error(
        'Desktop authentication not found. Please pair again.'
      );
    }

    if (allowRefresh && auth.expiresAt) {
      const remainingMs = new Date(auth.expiresAt).getTime() - Date.now();
      if (Number.isFinite(remainingMs) && remainingMs > 0 && remainingMs < this.TOKEN_REFRESH_WINDOW_MS) {
        const rotated = await this.tryRotateToken(device, auth);
        if (rotated) {
          return rotated;
        }
      }
    }

    return auth;
  }

  private async tryRotateToken(
    device: PairedDevice,
    currentAuth: DesktopAuthentication
  ): Promise<DesktopAuthentication | null> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    this.refreshInFlight = (async () => {
      try {
        const response = await this.transport.request({
          url: `${this.getDesktopBaseUrl(device)}/pair/refresh`,
          method: 'POST',
          protocol: device.protocol === 'https' ? 'https' : 'http',
          certFingerprint: device.certFingerprint ?? null,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${currentAuth.accessToken}`
          },
          body: JSON.stringify({})
        });
        if (!response.ok) {
          return null;
        }
        const json = await response.json() as {
          success?: boolean;
          data?: { authentication?: DesktopAuthentication };
        };
        const nextAuth = json?.data?.authentication;
        if (json?.success && nextAuth?.accessToken) {
          await this.secureStorage.setDeviceAuth(device.deviceId, nextAuth);
          return nextAuth;
        }
        return null;
      } catch {
        return null;
      } finally {
        this.refreshInFlight = null;
      }
    })();

    return this.refreshInFlight;
  }

  private getDesktopBaseUrl(device = this.getPairedDevice()): string {
    const protocol = device.protocol === 'https' ? 'https' : 'http';
    return `${protocol}://${device.ipAddress}:${device.port}`;
  }

  private async getAuthHeaders(allowRefresh = true): Promise<Record<string, string>> {
    const authentication = await this.getAuthentication(allowRefresh);

    return {
      'Authorization': `Bearer ${authentication.accessToken}`
    };
  }

  // ============================================================
  // CONFIRMATION CHALLENGES
  // ============================================================

  async requestConfirmationChallenge(
    operation: string,
    args: Record<string, unknown> = {}
  ): Promise<ConfirmationChallenge> {
    const res = await this.authedJsonFetch('/confirm/challenge', {
      method: 'POST',
      body: JSON.stringify({ operation, args })
    });

    const data = res.data as ConfirmationChallenge | undefined;
    if (!data?.confirmToken) {
      throw new Error('Desktop Agent failed to issue confirmation challenge.');
    }
    return data;
  }

  private async resolveConfirmToken(
    explicitToken: string | undefined,
    operation: string,
    args: Record<string, unknown>
  ): Promise<string> {
    if (explicitToken) {
      return explicitToken;
    }
    const challenge = await this.requestConfirmationChallenge(operation, args);
    return challenge.confirmToken;
  }

  // ============================================================
  // PAIRING STATUS
  // ============================================================

  async getPairingStatus(): Promise<PairingStatusResponse> {

    try {

      const device = this.getPairedDevice();
      const baseUrl = this.getDesktopBaseUrl(device);
      const authHeaders = await this.getAuthHeaders();

      const response = await this.transport.request({
        url: `${baseUrl}/pair/status`,
        method: 'GET',
        protocol: device.protocol === 'https' ? 'https' : 'http',
        certFingerprint: device.certFingerprint ?? null,
        headers: {
          ...authHeaders
        }
      });

      let result: PairingStatusResponse;

      try {

        result = await response.json() as PairingStatusResponse;

      } catch {

        result = {
          success: false,
          message: 'Invalid response from Desktop Agent.',
          data: {
            status: 'disconnected',
            paired: false,
            authenticated: false,
            device: null,
            expiresAt: null
          }
        };

      }

      if (response.status === 401) {

        console.warn(
          'Desktop Agent authentication expired or was revoked.'
        );

        await this.clearLocalPairing();

        return {
          success: false,
          message: 'Authentication expired.',
          data: {
            status: 'disconnected',
            paired: false,
            authenticated: false,
            device: null,
            expiresAt: null
          }
        };
      }

      if (!response.ok) {

        throw new Error(
          result?.message ||
          `Failed to get pairing status (${response.status})`
        );

      }

      if (
        result?.data?.paired === false ||
        result?.data?.status === 'disconnected' ||
        result?.data?.device?.status === 'disconnected'
      ) {

        console.warn(
          'Desktop Agent reports this mobile device as disconnected.'
        );

        await this.clearLocalPairing();

      }

      return result;

    } catch (error) {

      console.error('Failed to get pairing status:', error);

      throw error;
    }
  }

  // ============================================================
  // CONNECTION STATUS
  // ============================================================

  async getConnectionStatus(): Promise<PairingStatusResponse> {

    return this.getPairingStatus();
  }

  // ============================================================
  // CLEAR LOCAL PAIRING
  // ============================================================

  async clearLocalPairing(): Promise<void> {

    const activeId = this.pairedDevices.getActiveId();

    if (activeId) {
      await this.secureStorage.removeDeviceAuth(activeId);
      this.pairedDevices.forget(activeId, false);
    }

    localStorage.removeItem('paired_device');

    localStorage.removeItem('desktop_authentication');

    console.log('Mobile pairing and authentication data cleared.');
  }

  // ============================================================
  // APPLICATION  (saved to phone history)
  // ============================================================

  async openApplication(
    application: string
  ): Promise<DesktopResponse> {

    const command = `open:${application}`;

    try {

      const result = await this.authedJsonFetch('/application', {
        method: 'POST',
        body: JSON.stringify({
          action: 'open',
          application
        })
      });

      await this.history.record(
        'application',
        command,
        'success',
        result?.message || ''
      );

      return result;

    } catch (error) {

      await this.history.record(
        'application',
        command,
        'failed',
        error instanceof Error ? error.message : 'Command failed'
      );

      throw error;
    }
  }

  // ============================================================
  // CLOSE APPLICATION
  // ============================================================

  async closeApplication(
    application: string,
    confirmToken?: string
  ): Promise<DesktopResponse> {

    const command = `close:${application}`;

    try {
      const token = await this.resolveConfirmToken(confirmToken, 'application.close', {
        action: 'close',
        application: application.trim().toLowerCase()
      });

      const result = await this.authedJsonFetch('/application', {
        method: 'POST',
        headers: {
          'X-ADC-Confirm-Token': token
        },
        body: JSON.stringify({
          action: 'close',
          application
        })
      });

      await this.history.record(
        'application',
        command,
        'success',
        result?.message || ''
      );

      return result;

    } catch (error) {
      await this.history.record(
        'application',
        command,
        'failed',
        error instanceof Error ? error.message : 'Close command failed'
      );

      throw error;
    }
  }

  // ============================================================
  // SYSTEM COMMAND  (saved to phone history)
  // ============================================================

  async executeSystemCommand(
    command:
      | 'shutdown'
      | 'restart'
      | 'lock'
      | 'sleep',
    confirmToken?: string
  ): Promise<DesktopResponse> {

    try {
      const token = await this.resolveConfirmToken(confirmToken, 'system.power', {
        command
      });

      const result = await this.authedJsonFetch('/system', {
        method: 'POST',
        headers: {
          'X-ADC-Confirm-Token': token
        },
        body: JSON.stringify({
          command
        })
      });

      await this.history.record(
        'system',
        command,
        'success',
        result?.message || ''
      );

      return result;

    } catch (error) {

      await this.history.record(
        'system',
        command,
        'failed',
        error instanceof Error ? error.message : 'Command failed'
      );

      throw error;
    }
  }

  // ============================================================
  // SYSTEM INFORMATION
  // ============================================================

  async getSystemInfo(): Promise<DesktopResponse> {
    return this.authedJsonFetch('/system/info', {
      method: 'GET',
      cache: 'no-store'
    });
  }

  /** This phone's pairing record on the laptop (GET /device). */
  async getDevice(): Promise<DesktopResponse> {
    return this.authedJsonFetch('/device', {
      method: 'GET',
      cache: 'no-store'
    });
  }

  /** Desktop Agent settings, read-only (GET /settings). Changing them stays in the Desktop UI. */
  async getSettings(): Promise<DesktopResponse> {
    return this.authedJsonFetch('/settings', {
      method: 'GET',
      cache: 'no-store'
    });
  }

  // ============================================================
  // LOCAL AI PLANNING (optional; runs on the laptop, never in the cloud)
  // ============================================================

  /**
   * Asks the laptop's local AI for an action plan. The agent only proposes
   * steps; nothing is executed. Throws if AI is off/unavailable or the plan
   * was invalid, so the caller falls back to the rule-based parser.
   */
  async requestAiPlan(text: string): Promise<unknown> {
    const response = await this.authedJsonFetch('/ai/plan', {
      method: 'POST',
      body: JSON.stringify({ text })
    });
    return response.data;
  }

  // ============================================================
  // SYSTEM MAINTENANCE & LOGS
  // ============================================================

  /** Deletes temporary files on the laptop; needs a server-issued confirmation token. */
  async cleanupTempFiles(confirmToken?: string): Promise<DesktopResponse> {
    try {
      const token = await this.resolveConfirmToken(confirmToken, 'system.cleanup_temp', {});
      const result = await this.authedJsonFetch('/system/cleanup-temp', {
        method: 'POST',
        headers: {
          'X-ADC-Confirm-Token': token
        },
        body: JSON.stringify({})
      });

      const data = result.data as { message?: string } | undefined;
      await this.history.record(
        'system',
        'cleanup-temp',
        'success',
        data?.message || result.message || 'Temporary files cleaned.'
      );

      return result;
    } catch (error) {
      await this.history.record(
        'system',
        'cleanup-temp',
        'failed',
        error instanceof Error ? error.message : 'Temp cleanup failed'
      );
      throw error;
    }
  }

  async getLogs(limit = 20): Promise<DesktopResponse> {
    return this.authedJsonFetch(`/logs?limit=${encodeURIComponent(String(limit))}`, {
      method: 'GET',
      cache: 'no-store'
    });
  }

  async clearLogs(confirmToken?: string): Promise<DesktopResponse> {
    const token = await this.resolveConfirmToken(confirmToken, 'logs.clear', {});
    return this.authedJsonFetch('/logs', {
      method: 'DELETE',
      headers: {
        'X-ADC-Confirm-Token': token
      }
    });
  }

  // ============================================================
  // FILE OPERATIONS
  // ============================================================

  async getAllowedRoots(): Promise<DesktopResponse> {
    return this.authedJsonFetch('/files/allowed-roots', {
      method: 'GET',
      cache: 'no-store'
    });
  }

  async listDrives(): Promise<DesktopResponse> {
    return this.authedJsonFetch('/files/drives', {
      method: 'GET',
      cache: 'no-store'
    });
  }

  async listDirectory(path: string): Promise<DesktopResponse> {
    return this.authedJsonFetch(`/files/list?path=${encodeURIComponent(path)}`, {
      method: 'GET',
      cache: 'no-store'
    });
  }

  async openFile(path: string): Promise<DesktopResponse> {
    const result = await this.authedJsonFetch('/files/open', {
      method: 'POST',
      body: JSON.stringify({ path })
    });
    await this.history.record('system', `open-file:${path}`, 'success', result.message || '');
    return result;
  }

  async closeFile(path: string, confirmToken?: string): Promise<DesktopResponse> {
    const token = await this.resolveConfirmToken(confirmToken, 'files.close', { path: path.trim() });
    const result = await this.authedJsonFetch('/files/close', {
      method: 'POST',
      headers: {
        'X-ADC-Confirm-Token': token
      },
      body: JSON.stringify({ path })
    });
    await this.history.record('system', `close-file:${path}`, 'success', result.message || '');
    return result;
  }

  async createFolder(path: string, name: string): Promise<DesktopResponse> {
    const result = await this.authedJsonFetch('/files/folder', {
      method: 'POST',
      body: JSON.stringify({ path, name })
    });
    await this.history.record('system', `mkdir:${name}`, 'success', result.message || '');
    return result;
  }

  async renameItem(path: string, newName: string): Promise<DesktopResponse> {
    const result = await this.authedJsonFetch('/files/rename', {
      method: 'POST',
      body: JSON.stringify({ path, newName })
    });
    await this.history.record('system', `rename:${newName}`, 'success', result.message || '');
    return result;
  }

  async deleteItem(path: string, confirmToken?: string): Promise<DesktopResponse> {
    const token = await this.resolveConfirmToken(confirmToken, 'files.delete', { path: path.trim() });
    const result = await this.authedJsonFetch('/files/item', {
      method: 'DELETE',
      headers: {
        'X-ADC-Confirm-Token': token
      },
      body: JSON.stringify({ path })
    });
    await this.history.record('system', `delete:${path}`, 'success', result.message || '');
    return result;
  }

  /** Finds files and folders by name inside the allowed folders (GET /files/search). */
  async searchFiles(query: string, path?: string): Promise<DesktopResponse> {
    const params = new URLSearchParams({ query });
    if (path) {
      params.set('path', path);
    }
    return this.authedJsonFetch(`/files/search?${params.toString()}`, {
      method: 'GET',
      cache: 'no-store'
    });
  }

  /** Copies a file into a folder; never overwrites (POST /files/copy). */
  async copyItem(path: string, destination: string): Promise<DesktopResponse> {
    const result = await this.authedJsonFetch('/files/copy', {
      method: 'POST',
      body: JSON.stringify({ path, destination })
    });
    await this.history.record('system', `copy:${path}`, 'success', result.message || '');
    return result;
  }

  /** Moves a file or folder into a folder; needs a server confirmation (POST /files/move). */
  async moveItem(path: string, destination: string, confirmToken?: string): Promise<DesktopResponse> {
    const token = await this.resolveConfirmToken(confirmToken, 'files.move', {
      path: path.trim(),
      destination: destination.trim()
    });
    const result = await this.authedJsonFetch('/files/move', {
      method: 'POST',
      headers: {
        'X-ADC-Confirm-Token': token
      },
      body: JSON.stringify({ path, destination })
    });
    await this.history.record('system', `move:${path}`, 'success', result.message || '');
    return result;
  }

  // ============================================================
  // BROWSER, RUNNING APPS AND CLIPBOARD
  // ============================================================

  /** Opens a website on the laptop. The laptop validates the address (POST /browser/open). */
  async openWebsite(url: string, browser?: string): Promise<DesktopResponse> {
    return this.authedJsonFetch('/browser/open', {
      method: 'POST',
      body: JSON.stringify(browser ? { url, browser } : { url })
    });
  }

  /** Starts a web search on the laptop (POST /browser/search). The query is not stored in history. */
  async webSearch(query: string, engine?: string, browser?: string): Promise<DesktopResponse> {
    return this.authedJsonFetch('/browser/search', {
      method: 'POST',
      body: JSON.stringify({ query, ...(engine ? { engine } : {}), ...(browser ? { browser } : {}) })
    });
  }

  /** Applications with an open window (GET /application/running). */
  async getRunningApplications(): Promise<DesktopResponse> {
    return this.authedJsonFetch('/application/running', {
      method: 'GET',
      cache: 'no-store'
    });
  }

  /** Brings an open application to the front (POST /application/switch). */
  async switchApplication(application: string): Promise<DesktopResponse> {
    return this.authedJsonFetch('/application/switch', {
      method: 'POST',
      body: JSON.stringify({ application })
    });
  }

  /** Reads the laptop clipboard text; needs a server confirmation. Never written to history. */
  async readClipboard(confirmToken?: string): Promise<DesktopResponse> {
    const token = await this.resolveConfirmToken(confirmToken, 'clipboard.read', {});
    return this.authedJsonFetch('/clipboard/read', {
      method: 'POST',
      headers: {
        'X-ADC-Confirm-Token': token
      },
      body: JSON.stringify({})
    });
  }

  /** Clears the laptop clipboard; needs a server confirmation. */
  async clearClipboard(confirmToken?: string): Promise<DesktopResponse> {
    const token = await this.resolveConfirmToken(confirmToken, 'clipboard.clear', {});
    return this.authedJsonFetch('/clipboard/clear', {
      method: 'POST',
      headers: {
        'X-ADC-Confirm-Token': token
      },
      body: JSON.stringify({})
    });
  }

  // ============================================================
  // MOUSE OPERATIONS
  // ============================================================

  async moveMouse(payload: { x?: number; y?: number; dx?: number; dy?: number }): Promise<DesktopResponse> {
    return this.authedJsonFetch('/input/mouse/move', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async clickMouse(payload: { button?: 'left' | 'right' | 'middle'; x?: number; y?: number } = {}): Promise<DesktopResponse> {
    return this.authedJsonFetch('/input/mouse/click', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async doubleClickMouse(payload: { button?: 'left' | 'right' | 'middle'; x?: number; y?: number } = {}): Promise<DesktopResponse> {
    return this.authedJsonFetch('/input/mouse/double-click', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async dragMouse(payload: {
    fromX?: number;
    fromY?: number;
    toX?: number;
    toY?: number;
    dx?: number;
    dy?: number;
    button?: 'left' | 'right' | 'middle';
  }): Promise<DesktopResponse> {
    return this.authedJsonFetch('/input/mouse/drag', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async scrollMouse(payload: {
    amount?: number;
    direction?: 'up' | 'down' | 'left' | 'right';
    deltaX?: number;
    deltaY?: number;
  }): Promise<DesktopResponse> {
    return this.authedJsonFetch('/input/mouse/scroll', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  private async authedJsonFetch(path: string, init: RequestInit): Promise<DesktopResponse> {
    const device = this.getPairedDevice();
    const baseUrl = this.getDesktopBaseUrl(device);
    const authHeaders = await this.getAuthHeaders();

    const headers: Record<string, string> = {
      ...authHeaders,
      ...(init.headers as Record<string, string> | undefined)
    };

    if (init.body !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const response = await this.transport.request({
      url: `${baseUrl}${path}`,
      method: init.method || 'GET',
      protocol: device.protocol === 'https' ? 'https' : 'http',
      certFingerprint: device.certFingerprint ?? null,
      headers,
      body: typeof init.body === 'string' ? init.body : undefined
    });

    if (response.status === 401) {
      await this.clearLocalPairing();
      throw new Error('Authentication expired or was revoked. Please pair again.');
    }

    let result: DesktopResponse;
    try {
      result = (await response.json()) as DesktopResponse;
    } catch {
      result = {
        success: response.ok,
        message: response.ok ? 'OK' : `Request failed (${response.status})`
      };
    }

    if (!response.ok || result.success === false) {
      throw new Error(result?.message || `Request failed (${response.status})`);
    }

    return result;
  }

  // ============================================================
  // DISCONNECT
  // ============================================================

  async disconnect(): Promise<void> {

    let disconnectError: unknown = null;

    try {

      const device = this.getPairedDevice();
      const baseUrl = this.getDesktopBaseUrl(device);
      const authHeaders = await this.getAuthHeaders(false);

      const url = `${baseUrl}/pair/unpair`;

      console.log(
        'Sending disconnect request to Desktop Agent:',
        url
      );

      const response = await this.transport.request({
        url,
        method: 'POST',
        protocol: device.protocol === 'https' ? 'https' : 'http',
        certFingerprint: device.certFingerprint ?? null,
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders
        },
        body: JSON.stringify({})
      });

      let result: DesktopResponse | null = null;

      try {

        result = await response.json() as DesktopResponse;

      } catch {
        // Server returned no JSON body.
      }

      console.log('Desktop Agent disconnect response:', result);

      if (!response.ok) {

        throw new Error(
          result?.message ||
          `Disconnect failed (${response.status})`
        );

      }

      if (result && !result.success) {

        throw new Error(
          result.message ||
          'Desktop Agent rejected the disconnect request.'
        );

      }

      console.log('Desktop Agent disconnected successfully.');

    } catch (error) {

      disconnectError = error;

      console.error(
        'Desktop Agent disconnect request failed:',
        error
      );

    } finally {

      await this.clearLocalPairing();

    }

    if (disconnectError) {

      throw disconnectError;

    }
  }
}
