import { ComponentFixture, TestBed, fakeAsync, flush } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Router } from '@angular/router';

import { AiChatPage } from './ai-chat.page';
import { ChatEngineService } from '../services/chat-engine.service';
import { VoiceInputService, VoiceResult, VoiceState } from '../services/voice-input.service';

/** Voice service stand-in: the test decides what listen() returns. */
class FakeVoice {
  state = signal<VoiceState>('idle');
  partial = signal('');
  supported = true;
  next: VoiceResult = { ok: true, text: 'open notepad' };
  listen = jasmine.createSpy('listen').and.callFake(async () => this.next);
  stop = jasmine.createSpy('stop').and.resolveTo();
  cancel = jasmine.createSpy('cancel').and.resolveTo();
  get active(): boolean { return this.state() !== 'idle'; }
}

describe('AiChatPage voice input', () => {
  let fixture: ComponentFixture<AiChatPage>;
  let page: AiChatPage;
  let voice: FakeVoice;
  let engine: jasmine.SpyObj<ChatEngineService>;

  const micButton = () => fixture.nativeElement.querySelector('.mic-btn') as HTMLButtonElement;

  beforeEach(() => {
    localStorage.removeItem('ai_chat_history');
    voice = new FakeVoice();
    engine = jasmine.createSpyObj<ChatEngineService>('ChatEngineService', ['handle'], { hasPending: false });
    engine.handle.and.resolveTo({ replies: [{ text: 'Opening Notepad.', type: 'success' }] });

    TestBed.configureTestingModule({
      imports: [AiChatPage],
      providers: [
        { provide: ChatEngineService, useValue: engine },
        { provide: VoiceInputService, useValue: voice },
        { provide: Router, useValue: jasmine.createSpyObj<Router>('Router', ['navigate']) }
      ]
    });
    fixture = TestBed.createComponent(AiChatPage);
    page = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => localStorage.removeItem('ai_chat_history'));

  it('shows a mic button that starts voice input only when tapped', () => {
    expect(micButton()).toBeTruthy();
    expect(micButton().getAttribute('aria-label')).toBe('Start voice input');
    expect(voice.listen).not.toHaveBeenCalled();
  });

  it('puts the recognised text in the input for review and does NOT send it', fakeAsync(() => {
    micButton().click();
    flush();
    fixture.detectChanges();

    expect(voice.listen).toHaveBeenCalledTimes(1);
    expect(page.draft).toBe('open notepad');
    expect(engine.handle).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.voice-hint').textContent).toContain('then tap send');
  }));

  it('after review, Send passes the text to the existing chat engine', fakeAsync(() => {
    micButton().click();
    flush();
    page.draft = 'open notepad please';
    page.send();
    flush();

    expect(engine.handle).toHaveBeenCalledOnceWith('open notepad please');
  }));

  it('appends dictated text to what was already typed', fakeAsync(() => {
    page.draft = 'type';
    voice.next = { ok: true, text: 'hello world' };
    micButton().click();
    flush();
    expect(page.draft).toBe('type hello world');
  }));

  it('shows errors (e.g. permission denied) without adding chat messages', fakeAsync(() => {
    const before = page.messages.length;
    voice.next = { ok: false, code: 'permission_denied', message: 'Microphone permission was not granted.' };
    micButton().click();
    flush();
    fixture.detectChanges();

    const hint = fixture.nativeElement.querySelector('.voice-hint') as HTMLElement;
    expect(hint.classList).toContain('error');
    expect(hint.textContent).toContain('Microphone permission was not granted.');
    expect(page.messages.length).toBe(before);
    expect(page.draft).toBe('');
  }));

  it('a cancelled session shows no error', fakeAsync(() => {
    voice.next = { ok: false, code: 'cancelled', message: 'Voice input stopped.' };
    micButton().click();
    flush();
    expect(page.voiceHint).toBe('');
  }));

  it('while listening: shows the listening state, the mic becomes Stop, and input/send are disabled', async () => {
    voice.state.set('hearing');
    voice.partial.set('open chr');
    fixture.detectChanges();
    await fixture.whenStable(); // ngModel applies [disabled] asynchronously
    fixture.detectChanges();

    const status = fixture.nativeElement.querySelector('.voice-status') as HTMLElement;
    expect(status.textContent).toContain('Listening');
    expect(status.textContent).toContain('open chr');
    expect(micButton().classList).toContain('listening');
    expect(micButton().getAttribute('aria-label')).toBe('Stop voice input');
    expect((fixture.nativeElement.querySelector('.chat-input') as HTMLInputElement).disabled).toBeTrue();
    expect((fixture.nativeElement.querySelector('.send-btn') as HTMLButtonElement).disabled).toBeTrue();
  });

  it('tapping the mic again while listening stops (does not start a second session)', fakeAsync(() => {
    voice.state.set('listening');
    fixture.detectChanges();
    micButton().click();
    flush();
    expect(voice.stop).toHaveBeenCalledTimes(1);
    expect(voice.listen).not.toHaveBeenCalled();
  }));

  it('cannot start voice input while a command is running', fakeAsync(() => {
    page.busy = true;
    fixture.detectChanges();
    expect(micButton().disabled).toBeTrue();
    page.toggleVoice();
    flush();
    expect(voice.listen).not.toHaveBeenCalled();
  }));

  it('stops listening when the user leaves the page', () => {
    voice.state.set('listening');
    page.ionViewWillLeave();
    expect(voice.cancel).toHaveBeenCalled();
  });
});
