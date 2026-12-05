import { Injectable } from '@angular/core';
import { SecureStorageService, StoredDesktopAuth } from './secure-storage.service';
import {
  CertificateVerificationError,
  PinnedTransportService,
  TransportResponse
} from './pinned-transport.service';

export type DesktopAuth = StoredDesktopAuth;

export interface PairedDesktop {
  deviceId: string;
  deviceName: string;
  ipAddress: string;
  port: number;
  protocol?: 'http' | 'https';
  certFingerprint?: string | null;
  pairedAt: string;
  authentication?: DesktopAuth;
}

export type DeviceConnectionState =
  | 'online'
  | 'offline'
  | 'unpaired';

export interface DesktopHistoryItem {
  id: number;
  commandType: string;
  command: string;
  status: string;
  message?: string;
  createdAt: string;
}

const REGISTRY_KEY = 'paired_devices';
const ACTIVE_DEVICE_KEY = 'paired_device';
const ACTIVE_AUTH_KEY = 'desktop_authentication';

/**
 * Keeps a list of every desktop this phone has been paired with.
 * Non-secret device metadata lives in localStorage; per-laptop Bearer tokens
 * are stored exclusively in SecureStorageService (Android Keystore on native).
 */
@Injectable({
  providedIn: 'root'
})
export class PairedDevicesService {

  constructor(
    private secureStorage: SecureStorageService,
    private transport: PinnedTransportService
  ) {
    void this.secureStorage.migrateLegacyLocalStorageTokens();
  }

  // ============================================================
  // REGISTRY
  // ============================================================

  list(): PairedDesktop[] {

    const devices = this.read();

    // Migration: a desktop paired before this feature existed.
    const legacy = this.readActive();

    if (legacy && !devices.some(d => d.deviceId === legacy.deviceId)) {

      devices.push({
        ...legacy,
        pairedAt: new Date().toISOString()
      });

      this.write(devices);
    }

    return devices;
  }

  get(deviceId: string): PairedDesktop | undefined {
    return this.list().find(d => d.deviceId === deviceId);
  }

  getActiveId(): string | null {
    return this.readActive()?.deviceId ?? null;
  }

  /** Add (or update) a desktop after a successful pairing. */
  upsert(device: PairedDesktop): void {

    if (device.authentication?.accessToken) {
      void this.secureStorage.setDeviceAuth(device.deviceId, device.authentication);
    }

    const sanitized: PairedDesktop = {
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      ipAddress: device.ipAddress,
      port: device.port,
      protocol: device.protocol || 'http',
      certFingerprint: device.certFingerprint ?? null,
      pairedAt: device.pairedAt
    };

    const devices = this.read().filter(
      d => d.deviceId !== device.deviceId
    );

    devices.push(sanitized);

    this.write(devices);
  }

  /**
   * Remove a desktop from this phone.
   * If it was the active one, the most recently paired remaining
   * desktop becomes active (when promoteNext is true).
   */
  forget(
    deviceId: string,
    promoteNext = true
  ): { wasActive: boolean; remaining: number } {

    void this.secureStorage.removeDeviceAuth(deviceId);

    const wasActive = this.getActiveId() === deviceId;

    const remaining = this.read().filter(
      d => d.deviceId !== deviceId
    );

    this.write(remaining);

    if (wasActive) {

      const next = remaining[remaining.length - 1];

      if (next && promoteNext) {
        this.setActive(next);
      } else {
        localStorage.removeItem(ACTIVE_DEVICE_KEY);
        localStorage.removeItem(ACTIVE_AUTH_KEY);
      }
    }

    return { wasActive, remaining: remaining.length };
  }

  /**
   * If no desktop is active but others are still paired,
   * make the most recently paired one active.
   */
  ensureActive(): void {

    if (this.getActiveId()) return;

    const devices = this.read();
    const latest = devices[devices.length - 1];

    if (latest) {
      this.setActive(latest);
    }
  }

  /** Make a paired desktop the one the app controls. */
  setActive(device: PairedDesktop): void {

    localStorage.setItem(
      ACTIVE_DEVICE_KEY,
      JSON.stringify({
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        ipAddress: device.ipAddress,
        port: device.port,
        protocol: device.protocol || 'http',
        certFingerprint: device.certFingerprint ?? null
      })
    );

    if (device.authentication?.accessToken) {
      void this.secureStorage.setDeviceAuth(device.deviceId, device.authentication);
    }
    localStorage.removeItem(ACTIVE_AUTH_KEY);
  }

  // ============================================================
  // NETWORK
  // ============================================================

  /** Ask the desktop whether it is reachable and still paired. */
  async checkState(device: PairedDesktop): Promise<DeviceConnectionState> {

    try {

      const response = await this.request(
        device,
        '/pair/status',
        { method: 'GET' },
        4000
      );

      if (response.status === 401) {
        return 'unpaired';
      }

      const result = await response.json<{
        data?: { paired?: boolean; status?: string };
      }>();

      const paired =
        result?.data?.paired === true &&
        result?.data?.status !== 'disconnected';

      return paired ? 'online' : 'unpaired';

    } catch (error) {
      if (error instanceof CertificateVerificationError) {
        return 'unpaired';
      }
      return 'offline';
    }
  }

  /**
   * Tell the desktop to unpair, then remove it from this phone.
   * The device is ALWAYS removed locally, even if the desktop
   * could not be reached.
   */
  async disconnect(device: PairedDesktop): Promise<{
    remoteOk: boolean;
    wasActive: boolean;
    remaining: number;
  }> {

    let remoteOk = false;

    try {

      const response = await this.request(
        device,
        '/pair/unpair',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        },
        5000
      );

      remoteOk = response.ok;

    } catch {
      remoteOk = false;
    }

    return { remoteOk, ...this.forget(device.deviceId) };
  }

  /** Command history stored on the desktop. */
  async getHistory(
    device: PairedDesktop,
    limit = 100
  ): Promise<DesktopHistoryItem[]> {

    let response: TransportResponse;

    try {

      response = await this.request(
        device,
        `/logs?limit=${limit}`,
        { method: 'GET', cache: 'no-store' },
        8000
      );

    } catch (error) {
      if (error instanceof CertificateVerificationError) {
        throw error;
      }
      throw new Error(
        'Could not reach this desktop. Make sure it is turned on and on the same network.'
      );
    }

    if (response.status === 401) {
      throw new Error(
        'This desktop no longer accepts this phone. Pair again to view history.'
      );
    }

    const result = await response.json<{
      success?: boolean;
      message?: string;
      data?: { logs?: DesktopHistoryItem[] };
    }>();

    if (!response.ok || !result?.success) {
      throw new Error(
        result?.message || 'Unable to load command history.'
      );
    }

    return (result.data?.logs ?? []) as DesktopHistoryItem[];
  }

  private async request(
    device: PairedDesktop,
    path: string,
    init: RequestInit,
    timeoutMs: number
  ): Promise<TransportResponse> {

    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string> | undefined)
    };

    const storedAuth = await this.secureStorage.getDeviceAuth(device.deviceId);
    const token = storedAuth?.accessToken || device.authentication?.accessToken;

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const protocol = device.protocol === 'https' ? 'https' : 'http';

    return this.transport.request({
      url: `${protocol}://${device.ipAddress}:${device.port}${path}`,
      method: init.method || 'GET',
      headers,
      body: typeof init.body === 'string' ? init.body : undefined,
      timeoutMs,
      protocol,
      certFingerprint: device.certFingerprint ?? null
    });
  }

  // ============================================================
  // STORAGE HELPERS
  // ============================================================

  private read(): PairedDesktop[] {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(REGISTRY_KEY) || '[]'
      );
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private write(devices: PairedDesktop[]): void {
    const clean = devices.map(d => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      ipAddress: d.ipAddress,
      port: d.port,
      protocol: d.protocol || 'http',
      certFingerprint: d.certFingerprint ?? null,
      pairedAt: d.pairedAt
    }));
    localStorage.setItem(REGISTRY_KEY, JSON.stringify(clean));
  }

  private readActive():
    Omit<PairedDesktop, 'pairedAt' | 'authentication'> | null {
    try {
      const stored = localStorage.getItem(ACTIVE_DEVICE_KEY);
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  }
}