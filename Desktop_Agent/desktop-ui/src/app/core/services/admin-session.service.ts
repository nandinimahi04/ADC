import { Injectable, inject, signal } from '@angular/core';
import { HttpBackend, HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

/**
 * Local admin session for the Desktop UI.
 *
 * The agent serves this UI from its own HTTPS origin. To call protected
 * routes (devices, logs, settings, temp cleanup) the UI needs a local admin
 * session, obtained by exchanging a single-use launch code that
 * `npm run open-ui` puts in the URL fragment (`#adc-launch=<code>`).
 * Fragments are never sent to servers, and the code is removed from the
 * address bar immediately after reading it.
 */
export type AdminSessionState =
  | 'authenticated'
  | 'missing'
  | 'expired'
  | 'error';

interface SessionExchangeResponse {
  success: boolean;
  message?: string;
  data?: {
    token: string;
    expiresAt: string;
    idleTimeoutMs: number;
  };
}

const STORAGE_KEY = 'adc.desktopUi.adminSession';
const LAUNCH_PARAM = 'adc-launch';

@Injectable({
  providedIn: 'root'
})
export class AdminSessionService {

  /**
   * Raw HttpClient that bypasses interceptors, so the code exchange never
   * carries a stale Authorization header.
   */
  private readonly rawHttp = new HttpClient(inject(HttpBackend));

  private token: string | null = null;

  readonly state = signal<AdminSessionState>('missing');
  readonly message = signal<string>('');

  /** Called once at application start-up. */
  async initialize(): Promise<void> {
    const code = this.takeLaunchCodeFromLocation();

    if (code) {
      await this.exchange(code);
      return;
    }

    const stored = this.readStoredToken();
    if (stored) {
      this.token = stored;
      this.state.set('authenticated');
      this.message.set('');
      return;
    }

    this.state.set('missing');
    this.message.set('');
  }

  getToken(): string | null {
    return this.token;
  }

  /** Called by the interceptor when the agent rejects the session. */
  markExpired(): void {
    this.clear();
    this.state.set('expired');
  }

  async signOut(): Promise<void> {
    const token = this.token;
    this.clear();
    this.state.set('missing');

    if (token) {
      try {
        await firstValueFrom(
          this.rawHttp.delete('/local-auth/session', {
            headers: { Authorization: `Bearer ${token}` }
          })
        );
      } catch {
        // Session is dropped locally either way.
      }
    }
  }

  private async exchange(code: string): Promise<void> {
    try {
      const response = await firstValueFrom(
        this.rawHttp.post<SessionExchangeResponse>(
          '/local-auth/session',
          { code }
        )
      );

      const token = response?.data?.token;
      if (!response?.success || !token) {
        throw new Error(response?.message || 'Sign-in failed.');
      }

      this.token = token;
      this.writeStoredToken(token);
      this.state.set('authenticated');
      this.message.set('');
    } catch (error: any) {
      this.clear();
      this.state.set('error');
      this.message.set(
        error?.error?.message ||
        error?.message ||
        'Sign-in link is invalid or expired.'
      );
    }
  }

  private takeLaunchCodeFromLocation(): string | null {
    if (typeof window === 'undefined') {
      return null;
    }

    const hash = window.location.hash || '';
    const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
    const code = params.get(LAUNCH_PARAM);

    if (code === null) {
      return null;
    }

    // Remove the code from the address bar and history right away.
    params.delete(LAUNCH_PARAM);
    const remaining = params.toString();
    const cleanUrl =
      window.location.pathname +
      window.location.search +
      (remaining ? `#${remaining}` : '');
    window.history.replaceState(window.history.state, '', cleanUrl);

    return code.trim() || null;
  }

  private clear(): void {
    this.token = null;
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage may be unavailable.
    }
  }

  private readStoredToken(): string | null {
    try {
      return sessionStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  }

  private writeStoredToken(token: string): void {
    try {
      // sessionStorage: scoped to this tab and cleared when it closes.
      sessionStorage.setItem(STORAGE_KEY, token);
    } catch {
      // Keep the in-memory token only.
    }
  }
}
