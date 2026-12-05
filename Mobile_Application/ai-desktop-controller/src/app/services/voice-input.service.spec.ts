import { TestBed } from '@angular/core/testing';
import { PermissionState, PluginListenerHandle } from '@capacitor/core';

import {
  LOCAL_SPEECH,
  LocalSpeechPlugin,
  MAX_LISTEN_MS,
  NativeSpeechState,
  STOP_GRACE_MS,
  VoiceInputService,
  cleanTranscript
} from './voice-input.service';

/** Scriptable stand-in for LocalSpeechPlugin.java. */
class FakeSpeech implements LocalSpeechPlugin {
  available = true;
  reason = '';
  permission: PermissionState = 'granted';
  afterRequest: PermissionState = 'granted';
  calls: string[] = [];
  listeners: { partialResult: ((d: { text: string }) => void)[]; state: ((d: { state: NativeSpeechState }) => void)[] } =
    { partialResult: [], state: [] };
  removed = 0;
  private pending: { resolve: (v: { text: string }) => void; reject: (e: unknown) => void } | null = null;

  async isAvailable() { this.calls.push('isAvailable'); return { available: this.available, reason: this.reason }; }
  async checkPermissions() { this.calls.push('checkPermissions'); return { microphone: this.permission }; }
  async requestPermissions() {
    this.calls.push('requestPermissions');
    this.permission = this.afterRequest;
    return { microphone: this.permission };
  }
  start(): Promise<{ text: string }> {
    this.calls.push('start');
    return new Promise((resolve, reject) => { this.pending = { resolve, reject }; });
  }
  async stop() { this.calls.push('stop'); }
  async cancel() { this.calls.push('cancel'); this.fail('CANCELLED'); }
  addListener(event: 'partialResult' | 'state', listener: (data: never) => void): Promise<PluginListenerHandle> {
    const list = this.listeners[event] as ((data: never) => void)[];
    list.push(listener);
    return Promise.resolve({ remove: async () => { list.splice(list.indexOf(listener), 1); this.removed++; } });
  }

  get started(): boolean { return this.pending !== null; }
  emitState(state: NativeSpeechState) { this.listeners.state.forEach(l => l({ state })); }
  emitPartial(text: string) { this.listeners.partialResult.forEach(l => l({ text })); }
  finish(text: string) { const p = this.pending; this.pending = null; p?.resolve({ text }); }
  fail(code: string) { const p = this.pending; this.pending = null; p?.reject(Object.assign(new Error(code), { code })); }
}

/** Lets pending promises (permission checks, listener setup) run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

describe('VoiceInputService', () => {
  let fake: FakeSpeech;
  let voice: VoiceInputService;

  function setup(plugin: LocalSpeechPlugin | null): void {
    TestBed.configureTestingModule({ providers: [{ provide: LOCAL_SPEECH, useValue: plugin }] });
    voice = TestBed.inject(VoiceInputService);
  }

  beforeEach(() => {
    fake = new FakeSpeech();
  });

  it('is unsupported outside the Android app and never touches a microphone there', async () => {
    setup(null);
    expect(voice.supported).toBeFalse();
    const result = await voice.listen();
    expect(result).toEqual(jasmine.objectContaining({ ok: false, code: 'unsupported' }));
    expect(voice.state()).toBe('idle');
  });

  it('does nothing until listen() is called (no background recording)', async () => {
    setup(fake);
    await flush();
    expect(fake.calls).toEqual([]);
    expect(voice.active).toBeFalse();
  });

  it('with permission already granted: listens once, shows states and partial text, returns the transcript', async () => {
    setup(fake);
    const pending = voice.listen();
    expect(voice.state()).toBe('starting');
    await flush();

    expect(fake.calls).toEqual(['isAvailable', 'checkPermissions', 'start']);
    expect(voice.state()).toBe('listening');

    fake.emitState('hearing');
    fake.emitPartial('open note');
    expect(voice.state()).toBe('hearing');
    expect(voice.partial()).toBe('open note');

    fake.emitState('processing');
    expect(voice.state()).toBe('processing');
    fake.finish('  open notepad  ');

    expect(await pending).toEqual({ ok: true, text: 'open notepad' });
    expect(voice.state()).toBe('idle');
    expect(voice.partial()).toBe('');
    expect(fake.removed).toBe(2);
  });

  it('asks for the microphone permission on first use and continues when granted', async () => {
    fake.permission = 'prompt';
    fake.afterRequest = 'granted';
    setup(fake);
    const pending = voice.listen();
    await flush();
    expect(fake.calls).toEqual(['isAvailable', 'checkPermissions', 'requestPermissions', 'start']);
    fake.finish('battery');
    expect(await pending).toEqual({ ok: true, text: 'battery' });
  });

  it('asks again after an earlier "deny" (prompt-with-rationale)', async () => {
    fake.permission = 'prompt-with-rationale';
    setup(fake);
    const pending = voice.listen();
    await flush();
    expect(fake.calls).toContain('requestPermissions');
    fake.finish('cpu');
    expect((await pending).ok).toBeTrue();
  });

  it('permission refused: does not start the recogniser and explains how to retry', async () => {
    fake.permission = 'prompt';
    fake.afterRequest = 'prompt-with-rationale';
    setup(fake);
    const result = await voice.listen();
    expect(result).toEqual(jasmine.objectContaining({ ok: false, code: 'permission_denied' }));
    expect(fake.calls).not.toContain('start');
    expect(voice.state()).toBe('idle');
  });

  it('permission permanently denied: Android answers "denied" without a dialog, the user is pointed to Settings, the mic is not opened', async () => {
    fake.permission = 'denied';
    fake.afterRequest = 'denied';
    setup(fake);
    const result = await voice.listen();
    expect(result.ok).toBeFalse();
    if (!result.ok) {
      expect(result.code).toBe('permission_blocked');
      expect(result.message).toContain('Settings');
    }
    expect(fake.calls).toEqual(['isAvailable', 'checkPermissions', 'requestPermissions']);
  });

  it('a stale cached "denied" (e.g. a dismissed dialog) does not lock the user out: Android is asked again', async () => {
    fake.permission = 'denied';
    fake.afterRequest = 'granted';
    setup(fake);
    const pending = voice.listen();
    await flush();
    expect(fake.calls).toEqual(['isAvailable', 'checkPermissions', 'requestPermissions', 'start']);
    fake.finish('memory');
    expect(await pending).toEqual({ ok: true, text: 'memory' });
  });

  it('a permission check that throws is treated as not granted and never opens the mic', async () => {
    fake.checkPermissions = () => Promise.reject(new Error('bridge error'));
    setup(fake);
    expect(await voice.listen()).toEqual(jasmine.objectContaining({ ok: false, code: 'permission_denied' }));
    expect(fake.calls).not.toContain('start');
  });

  it('no on-device recogniser / old Android / no microphone: reports unavailable without asking for permission', async () => {
    for (const reason of ['no_on_device_recognizer', 'android_version', 'no_microphone']) {
      fake = new FakeSpeech();
      fake.available = false;
      fake.reason = reason;
      TestBed.resetTestingModule();
      setup(fake);
      const result = await voice.listen();
      expect(result).toEqual(jasmine.objectContaining({ ok: false, code: 'unavailable' }));
      expect(fake.calls).toEqual(['isAvailable']);
    }
  });

  it('empty or whitespace-only speech is reported as "nothing heard"', async () => {
    setup(fake);
    const pending = voice.listen();
    await flush();
    fake.finish('   \n ');
    expect(await pending).toEqual(jasmine.objectContaining({ ok: false, code: 'no_speech' }));
  });

  it('maps native recogniser errors to friendly codes', async () => {
    const cases: [string, string][] = [
      ['NO_SPEECH', 'no_speech'],
      ['AUDIO', 'audio'],
      ['BUSY', 'busy'],
      ['LANGUAGE_UNAVAILABLE', 'language_unavailable'],
      ['PERMISSION_DENIED', 'permission_denied'],
      ['UNAVAILABLE', 'unavailable'],
      ['SOMETHING_ELSE', 'error']
    ];
    setup(fake);
    for (const [native, expected] of cases) {
      const pending = voice.listen();
      await flush();
      fake.fail(native);
      const result = await pending;
      expect(result.ok).toBeFalse();
      if (!result.ok) expect(result.code).withContext(native).toBe(expected);
      expect(voice.state()).toBe('idle');
    }
  });

  it('stop() ends listening and keeps the words heard', async () => {
    setup(fake);
    const pending = voice.listen();
    await flush();
    await voice.stop();
    expect(fake.calls).toContain('stop');
    expect(voice.state()).toBe('processing');
    fake.finish('list drives');
    expect(await pending).toEqual({ ok: true, text: 'list drives' });
  });

  it('cancel() discards the result', async () => {
    setup(fake);
    const pending = voice.listen();
    await flush();
    await voice.cancel();
    expect(await pending).toEqual(jasmine.objectContaining({ ok: false, code: 'cancelled' }));
    expect(voice.state()).toBe('idle');
  });

  it('a stop tap during the permission prompt never opens the microphone', async () => {
    let releasePermission!: () => void;
    fake.permission = 'prompt';
    fake.requestPermissions = () => new Promise(resolve => {
      fake.calls.push('requestPermissions');
      releasePermission = () => resolve({ microphone: 'granted' });
    });
    setup(fake);
    const pending = voice.listen();
    await flush();
    await voice.stop();
    releasePermission();
    expect(await pending).toEqual(jasmine.objectContaining({ ok: false, code: 'cancelled' }));
    expect(fake.calls).not.toContain('start');
  });

  it('refuses a second listen() while one is running', async () => {
    setup(fake);
    const first = voice.listen();
    await flush();
    expect(await voice.listen()).toEqual(jasmine.objectContaining({ ok: false, code: 'busy' }));
    fake.finish('help');
    expect((await first).ok).toBeTrue();
  });

  it(`stops automatically after ${MAX_LISTEN_MS / 1000} s`, async () => {
    jasmine.clock().install();
    try {
      setup(fake);
      const pending = voice.listen();
      await flush();
      expect(fake.calls).not.toContain('stop');
      jasmine.clock().tick(MAX_LISTEN_MS + 1);
      await flush();
      expect(fake.calls).toContain('stop');
      fake.finish('screenshot');
      expect((await pending).ok).toBeTrue();
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it(`if the recogniser never answers after stop, the session is cancelled after ${STOP_GRACE_MS / 1000} s`, async () => {
    jasmine.clock().install();
    try {
      setup(fake);
      const pending = voice.listen();
      await flush();
      await voice.stop();
      expect(fake.calls).not.toContain('cancel');
      jasmine.clock().tick(STOP_GRACE_MS + 1);
      await flush();
      expect(fake.calls).toContain('cancel');
      expect(await pending).toEqual(jasmine.objectContaining({ ok: false, code: 'cancelled' }));
      expect(voice.state()).toBe('idle');
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('the stop guard is cleared when the result arrives in time (no stray cancel later)', async () => {
    jasmine.clock().install();
    try {
      setup(fake);
      const pending = voice.listen();
      await flush();
      await voice.stop();
      fake.finish('battery');
      expect((await pending).ok).toBeTrue();
      jasmine.clock().tick(STOP_GRACE_MS + 1);
      await flush();
      expect(fake.calls).not.toContain('cancel');
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('cleanTranscript strips control characters and limits length', () => {
    expect(cleanTranscript('open\u0000 chrome\r\n now')).toBe('open chrome now');
    expect(cleanTranscript(42)).toBe('');
    expect(cleanTranscript('a'.repeat(900)).length).toBe(500);
  });
});
