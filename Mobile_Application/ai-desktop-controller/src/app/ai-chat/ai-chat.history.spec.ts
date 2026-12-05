import { TestBed, fakeAsync, flush } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Router } from '@angular/router';

import { AiChatPage } from './ai-chat.page';
import { ChatEngineService } from '../services/chat-engine.service';
import { VoiceInputService } from '../services/voice-input.service';

/** Private replies (PC clipboard text) are shown but never saved in the chat history. */
describe('AiChatPage saved history', () => {
  const KEY = 'ai_chat_history';

  beforeEach(() => localStorage.removeItem(KEY));
  afterEach(() => localStorage.removeItem(KEY));

  it('does not write clipboard text to localStorage', fakeAsync(() => {
    const engine = jasmine.createSpyObj<ChatEngineService>('ChatEngineService', ['handle'], { hasPending: false });
    engine.handle.and.resolveTo({
      replies: [{ text: 'Clipboard text on your PC (not saved in this chat):\nmy-password-123', type: 'info', sensitive: true }]
    });
    const voice = {
      state: signal('idle'), partial: signal(''), supported: false, active: false,
      listen: jasmine.createSpy('listen'),
      stop: jasmine.createSpy('stop').and.resolveTo(),
      cancel: jasmine.createSpy('cancel').and.resolveTo()
    };

    TestBed.configureTestingModule({
      imports: [AiChatPage],
      providers: [
        { provide: ChatEngineService, useValue: engine },
        { provide: VoiceInputService, useValue: voice },
        { provide: Router, useValue: jasmine.createSpyObj<Router>('Router', ['navigate']) }
      ]
    });
    const fixture = TestBed.createComponent(AiChatPage);
    const page = fixture.componentInstance;
    fixture.detectChanges();

    page.draft = 'show the clipboard';
    page.send();
    flush();

    // On screen for this session...
    expect(JSON.stringify(page.messages)).toContain('my-password-123');
    // ...but never in storage.
    const saved = localStorage.getItem(KEY) ?? '';
    expect(saved).not.toContain('my-password-123');
    expect(saved).toContain('Clipboard text hidden');
  }));
});
