import { Injectable } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';

interface SecureStoragePluginInterface {
  setItem(options: { key: string; value: string }): Promise<{ success: boolean }>;
  getItem(options: { key: string }): Promise<{ value: string | null }>;
  removeItem(options: { key: string }): Promise<{ success: boolean }>;
  clear(): Promise<{ success: boolean }>;
}

const SecureStorageNative = registerPlugin<SecureStoragePluginInterface>('SecureStorage');

export interface StoredDesktopAuth {
  accessToken: string;
  tokenType: string;
  expiresAt: string;
  sessionId?: string;
  idleTimeoutMs?: number;
}

const AUTH_PREFIX = 'adc_auth:';

/**
 * Credential storage backed by Android Keystore (AES-256-GCM) on native Android.
 * On web/dev environments, credentials stay in an in-memory map (never plaintext localStorage).
 */
@Injectable({
  providedIn: 'root'
})
export class SecureStorageService {
  private readonly memoryFallback = new Map<string, string>();
  private migrationDone = false;

  private get useNativeKeystore(): boolean {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  }

  async setSecret(key: string, value: string): Promise<void> {
    if (this.useNativeKeystore) {
      await SecureStorageNative.setItem({ key, value });
      return;
    }
    this.memoryFallback.set(key, value);
  }

  async getSecret(key: string): Promise<string | null> {
    if (this.useNativeKeystore) {
      const res = await SecureStorageNative.getItem({ key });
      return res?.value ?? null;
    }
    return this.memoryFallback.get(key) ?? null;
  }

  async removeSecret(key: string): Promise<void> {
    if (this.useNativeKeystore) {
      await SecureStorageNative.removeItem({ key });
      return;
    }
    this.memoryFallback.delete(key);
  }

  async setDeviceAuth(deviceId: string, auth: StoredDesktopAuth): Promise<void> {
    if (!deviceId || !auth?.accessToken) {
      return;
    }
    await this.setSecret(`${AUTH_PREFIX}${deviceId}`, JSON.stringify(auth));
  }

  async getDeviceAuth(deviceId: string): Promise<StoredDesktopAuth | null> {
    if (!deviceId) {
      return null;
    }
    await this.migrateLegacyLocalStorageTokens();

    const raw = await this.getSecret(`${AUTH_PREFIX}${deviceId}`);
    if (!raw) {
      return null;
    }

    try {
      const parsed = JSON.parse(raw) as StoredDesktopAuth;
      return parsed?.accessToken ? parsed : null;
    } catch {
      return null;
    }
  }

  async removeDeviceAuth(deviceId: string): Promise<void> {
    if (!deviceId) {
      return;
    }
    await this.removeSecret(`${AUTH_PREFIX}${deviceId}`);
  }

  /**
   * Migrates and scrubs any legacy plaintext access tokens previously stored in localStorage.
   */
  async migrateLegacyLocalStorageTokens(): Promise<void> {
    if (this.migrationDone) {
      return;
    }
    this.migrationDone = true;

    try {
      const legacyActiveDeviceRaw = localStorage.getItem('paired_device');
      const legacyActiveAuthRaw = localStorage.getItem('desktop_authentication');

      if (legacyActiveDeviceRaw && legacyActiveAuthRaw) {
        const device = JSON.parse(legacyActiveDeviceRaw) as { deviceId?: string };
        const auth = JSON.parse(legacyActiveAuthRaw) as StoredDesktopAuth;
        if (device?.deviceId && auth?.accessToken) {
          await this.setDeviceAuth(device.deviceId, auth);
        }
      }
      localStorage.removeItem('desktop_authentication');

      const registryRaw = localStorage.getItem('paired_devices');
      if (registryRaw) {
        const list = JSON.parse(registryRaw) as Array<Record<string, unknown>>;
        if (Array.isArray(list)) {
          let changed = false;
          for (const entry of list) {
            const devId = typeof entry['deviceId'] === 'string' ? entry['deviceId'] : '';
            const auth = entry['authentication'] as StoredDesktopAuth | undefined;
            if (devId && auth?.accessToken) {
              await this.setDeviceAuth(devId, auth);
              delete entry['authentication'];
              changed = true;
            }
          }
          if (changed) {
            localStorage.setItem('paired_devices', JSON.stringify(list));
          }
        }
      }
    } catch {
      localStorage.removeItem('desktop_authentication');
    }
  }
}
