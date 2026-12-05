import { Injectable } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { environment } from '../../environments/environment';

interface PinnedHttpPluginInterface {
  request(options: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    expectedFingerprint?: string;
    allowCleartext?: boolean;
  }): Promise<{
    status: number;
    body: string;
    headers: Record<string, string>;
  }>;
}

const PinnedHttpNative = registerPlugin<PinnedHttpPluginInterface>('PinnedHttp');

export interface TransportRequestOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  protocol?: 'http' | 'https';
  certFingerprint?: string | null;
}

export interface TransportResponse {
  ok: boolean;
  status: number;
  json<T = unknown>(): Promise<T>;
  text(): Promise<string>;
}

export class CertificateVerificationError extends Error {
  constructor(
    public readonly code: 'CERT_MISMATCH' | 'CERT_EXPIRED' | 'CERT_UNPINNED' | 'CERT_INVALID' | 'CLEARTEXT_BLOCKED',
    message: string
  ) {
    super(message);
    this.name = 'CertificateVerificationError';
  }
}

/**
 * Enforces HTTPS certificate fingerprint pinning on native Android before sending
 * Authorization tokens, and blocks cleartext HTTP in production builds.
 */
@Injectable({
  providedIn: 'root'
})
export class PinnedTransportService {

  private get useNativePinnedHttp(): boolean {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  }

  async request(options: TransportRequestOptions): Promise<TransportResponse> {
    const parsedUrl = new URL(options.url);
    const isHttps = parsedUrl.protocol === 'https:';
    const isProduction = environment.production === true;
    const expectedFingerprint = (options.certFingerprint || '').trim();

    if (!isHttps && isProduction) {
      throw new CertificateVerificationError(
        'CLEARTEXT_BLOCKED',
        'Cleartext HTTP connections are blocked in production builds. Pair over HTTPS.'
      );
    }

    if (isHttps && !expectedFingerprint) {
      throw new CertificateVerificationError(
        'CERT_UNPINNED',
        'HTTPS connection refused because no pinned laptop certificate fingerprint was stored. Please re-pair.'
      );
    }

    if (this.useNativePinnedHttp) {
      try {
        const res = await PinnedHttpNative.request({
          url: options.url,
          method: options.method || 'GET',
          headers: options.headers,
          body: options.body,
          timeoutMs: options.timeoutMs ?? 15000,
          expectedFingerprint: isHttps ? expectedFingerprint : undefined,
          allowCleartext: !isProduction
        });

        const rawBody = res.body ?? '';
        return {
          ok: res.status >= 200 && res.status < 300,
          status: res.status,
          text: async () => rawBody,
          json: async <T>() => JSON.parse(rawBody || '{}') as T
        };
      } catch (err: unknown) {
        const errObj = err as { code?: string; message?: string };
        const code = errObj?.code;
        if (
          code === 'CERT_MISMATCH' ||
          code === 'CERT_EXPIRED' ||
          code === 'CERT_UNPINNED' ||
          code === 'CERT_INVALID' ||
          code === 'CLEARTEXT_BLOCKED'
        ) {
          throw new CertificateVerificationError(
            code,
            this.friendlyCertificateMessage(code, errObj?.message)
          );
        }
        throw new Error(errObj?.message || 'Network request failed.');
      }
    }

    // Browser / web dev runtime
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
    try {
      const response = await fetch(options.url, {
        method: options.method || 'GET',
        headers: options.headers,
        body: options.body,
        cache: 'no-store',
        signal: controller.signal
      });
      return {
        ok: response.ok,
        status: response.status,
        text: () => response.text(),
        json: <T>() => response.json() as Promise<T>
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private friendlyCertificateMessage(
    code: CertificateVerificationError['code'],
    rawMessage?: string
  ): string {
    switch (code) {
      case 'CERT_MISMATCH':
        return 'Desktop certificate fingerprint changed and does not match the pinned QR certificate. Re-pair this laptop before connecting.';
      case 'CERT_EXPIRED':
        return 'Desktop TLS certificate has expired. Rotate the certificate on your PC and re-pair.';
      case 'CERT_UNPINNED':
        return 'Missing certificate fingerprint for HTTPS connection. Please re-pair this laptop.';
      case 'CLEARTEXT_BLOCKED':
        return 'Unencrypted HTTP is disabled in production. Configure HTTPS on the Desktop Agent and re-pair.';
      default:
        return rawMessage || 'Desktop TLS certificate verification failed.';
    }
  }
}
