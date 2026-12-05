import { Injectable, InjectionToken, NgZone, inject, signal } from '@angular/core';
import { Capacitor, PermissionState, PluginListenerHandle, registerPlugin } from '@capacitor/core';

/**
 * Voice input for AI Chat.
 *
 * - Uses the app's own native plugin (LocalSpeechPlugin.java), which runs Android's
 *   ON-DEVICE speech recogniser only. Audio and transcripts never leave the phone,
 *   and nothing is sent to the laptop until the user presses Send.
 * - The browser Web Speech API is deliberately not used: in Chrome it streams audio
 *   to a cloud service. In a browser, voice input is simply unavailable.
 * - The microphone is opened only from an explicit tap, for one utterance at most
 *   MAX_LISTEN_MS long; it is never recording in the background.
 */

export type NativeSpeechState = 'idle' | 'listening' | 'hearing' | 'processing';
export type VoiceState = 'idle' | 'starting' | NativeSpeechState;

export interface LocalSpeechPlugin {
  isAvailable(): Promise<{ available: boolean; reason: string }>;
  checkPermissions(): Promise<{ microphone: PermissionState }>;
  requestPermissions(): Promise<{ microphone: PermissionState }>;
  start(options?: { language?: string }): Promise<{ text: string }>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
  addListener(event: 'partialResult', listener: (data: { text: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'state', listener: (data: { state: NativeSpeechState }) => void): Promise<PluginListenerHandle>;
}

/** The native plugin on Android; null anywhere else (browser, tests). */
export const LOCAL_SPEECH = new InjectionToken<LocalSpeechPlugin | null>('LOCAL_SPEECH', {
  providedIn: 'root',
  factory: () => (Capacitor.getPlatform() === 'android' ? registerPlugin<LocalSpeechPlugin>('LocalSpeech') : null)
});

export type VoiceErrorCode =
  | 'unsupported'
  | 'unavailable'
  | 'permission_denied'
  | 'permission_blocked'
  | 'no_speech'
  | 'audio'
  | 'busy'
  | 'language_unavailable'
  | 'cancelled'
  | 'error';

export type VoiceResult =
  | { ok: true; text: string }
  | { ok: false; code: VoiceErrorCode; message: string };

export const MAX_LISTEN_MS = 30_000;
/** After stop, how long to wait for the final result before cancelling. */
export const STOP_GRACE_MS = 10_000;
export const MAX_TRANSCRIPT_CHARS = 500;

const MESSAGES: Record<VoiceErrorCode, string> = {
  unsupported: 'Voice input works in the Android app only. It is off in the browser because browser speech services send audio to the cloud.',
  unavailable: 'Voice input is not available on this phone.',
  permission_denied: 'Microphone permission was not granted. Tap the mic again if you want to allow it.',
  permission_blocked: 'Microphone access is turned off for this app. Enable it in Android Settings → Apps → this app → Permissions → Microphone.',
  no_speech: "I didn't catch anything. Tap the mic and try again.",
  audio: 'The microphone could not be used. Another app may be using it.',
  busy: 'Speech recognition is busy. Try again in a moment.',
  language_unavailable: "The offline speech pack for your phone's language is not installed. Add it in Android Settings (offline speech recognition), then try again.",
  cancelled: 'Voice input stopped.',
  error: 'Voice input failed. You can still type your message.'
};

const UNAVAILABLE_REASONS: Record<string, string> = {
  android_version: 'Voice input needs Android 12 or newer (on-device speech recognition).',
  no_microphone: 'No microphone was found on this phone.',
  no_on_device_recognizer: 'This phone has no on-device speech recogniser, so voice input is off (audio must stay on your phone).'
};

const NATIVE_CODES: Record<string, VoiceErrorCode> = {
  UNAVAILABLE: 'unavailable',
  PERMISSION_DENIED: 'permission_denied',
  NO_SPEECH: 'no_speech',
  AUDIO: 'audio',
  BUSY: 'busy',
  LANGUAGE_UNAVAILABLE: 'language_unavailable',
  CANCELLED: 'cancelled'
};

function fail(code: VoiceErrorCode, message = MESSAGES[code]): VoiceResult {
  return { ok: false, code, message };
}

/** Removes control characters, collapses whitespace and limits the length. */
export function cleanTranscript(text: unknown): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TRANSCRIPT_CHARS);
}

@Injectable({ providedIn: 'root' })
export class VoiceInputService {
  /** What the UI should show. */
  readonly state = signal<VoiceState>('idle');
  /** Words recognised so far in the current utterance (never stored). */
  readonly partial = signal('');

  private readonly plugin = inject(LOCAL_SPEECH);
  private readonly zone = inject(NgZone);
  private handles: PluginListenerHandle[] = [];
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private stopGuard: ReturnType<typeof setTimeout> | null = null;
  private cancelRequested = false;
  private nativeStarted = false;

  get supported(): boolean {
    return this.plugin !== null;
  }

  get active(): boolean {
    return this.state() !== 'idle';
  }

  /**
   * Listens for one utterance after the user tapped the mic. Asks for the
   * microphone permission first if needed. Never throws.
   */
  async listen(): Promise<VoiceResult> {
    const plugin = this.plugin;
    if (!plugin) return fail('unsupported');
    if (this.active) return fail('busy');

    this.state.set('starting');
    this.partial.set('');
    this.cancelRequested = false;
    this.nativeStarted = false;

    try {
      const availability = await plugin.isAvailable();
      if (!availability?.available) {
        return fail('unavailable', UNAVAILABLE_REASONS[availability?.reason] ?? MESSAGES.unavailable);
      }

      const denied = await this.ensurePermission(plugin);
      if (denied) return denied;
      if (this.cancelRequested) return fail('cancelled');

      await this.attachListeners(plugin);
      this.maxTimer = setTimeout(() => void this.stop(), MAX_LISTEN_MS);
      this.nativeStarted = true;
      this.state.set('listening');

      const result = await plugin.start();
      const text = cleanTranscript(result?.text);
      return text ? { ok: true, text } : fail('no_speech');
    } catch (error) {
      const code = NATIVE_CODES[String((error as { code?: unknown })?.code ?? '')] ?? 'error';
      return fail(code);
    } finally {
      if (this.maxTimer) clearTimeout(this.maxTimer);
      if (this.stopGuard) clearTimeout(this.stopGuard);
      this.maxTimer = null;
      this.stopGuard = null;
      this.nativeStarted = false;
      await this.detachListeners();
      this.state.set('idle');
      this.partial.set('');
    }
  }

  /** Stops listening and keeps what was heard (the pending listen() resolves with it). */
  async stop(): Promise<void> {
    if (!this.plugin || !this.active) return;
    if (!this.nativeStarted) {
      this.cancelRequested = true;
      return;
    }
    this.state.set('processing');
    // If the recogniser never answers after stop, give up and release it.
    if (!this.stopGuard) {
      this.stopGuard = setTimeout(() => void this.cancel(), STOP_GRACE_MS);
    }
    try {
      await this.plugin.stop();
    } catch {
      /* the pending listen() reports the error */
    }
  }

  /** Stops listening and discards the result (e.g. when leaving the page). */
  async cancel(): Promise<void> {
    if (!this.plugin || !this.active) return;
    this.cancelRequested = true;
    if (!this.nativeStarted) return;
    try {
      await this.plugin.cancel();
    } catch {
      /* nothing to clean up */
    }
  }

  // ------------------------------------------------------------------

  private async ensurePermission(plugin: LocalSpeechPlugin): Promise<VoiceResult | null> {
    let status: PermissionState;
    try {
      status = (await plugin.checkPermissions()).microphone;
      if (status === 'granted') return null;
      // Ask Android even when Capacitor reports 'denied': that value is cached by
      // Capacitor (also after a merely dismissed dialog) and can be stale. If the
      // permission really is blocked, Android answers at once without a dialog.
      status = (await plugin.requestPermissions()).microphone;
    } catch {
      return fail('permission_denied');
    }
    if (status === 'granted') return null;
    return status === 'denied' ? fail('permission_blocked') : fail('permission_denied');
  }

  private async attachListeners(plugin: LocalSpeechPlugin): Promise<void> {
    this.handles = [
      await plugin.addListener('partialResult', data =>
        this.zone.run(() => this.partial.set(cleanTranscript(data?.text)))),
      await plugin.addListener('state', data =>
        this.zone.run(() => {
          const next = data?.state;
          if (this.active && (next === 'listening' || next === 'hearing' || next === 'processing')) {
            this.state.set(next);
          }
        }))
    ];
  }

  private async detachListeners(): Promise<void> {
    const handles = this.handles;
    this.handles = [];
    await Promise.all(handles.map(handle => handle.remove().catch(() => undefined)));
  }
}
