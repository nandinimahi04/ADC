import { AfterViewInit, Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import {
  IonContent,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonIcon,
  IonFooter
} from '@ionic/angular/standalone';

import { addIcons } from 'ionicons';
import {
  gridOutline,
  chatbubbleEllipsesOutline,
  appsOutline,
  timeOutline,
  settingsOutline,
  hardwareChipOutline,
  trashOutline,
  send,
  micOutline,
  stop
} from 'ionicons/icons';

import { BotReplyType, ChatEngineService } from '../services/chat-engine.service';
import { VoiceInputService } from '../services/voice-input.service';

interface ChatMessage {
  id: number;
  from: 'user' | 'bot';
  text: string;
  type: BotReplyType;
  time: number;
  /** Private text (the PC clipboard): shown in this session only, never saved. */
  sensitive?: boolean;
}

const STORAGE_KEY = 'ai_chat_history';
const MAX_SAVED_MESSAGES = 60;

@Component({
  selector: 'app-ai-chat',
  templateUrl: './ai-chat.page.html',
  styleUrls: ['./ai-chat.page.scss'],
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    IonContent,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonIcon,
    IonFooter
  ]
})
export class AiChatPage implements OnInit, AfterViewInit, OnDestroy {

  @ViewChild(IonContent) content?: IonContent;
  @ViewChild('chatInput') chatInput?: ElementRef<HTMLInputElement>;

  messages: ChatMessage[] = [];
  draft = '';
  busy = false;
  keyboardOpen = false;

  /** Short status under the input after voice input (review hint or error). */
  voiceHint = '';
  voiceHintIsError = false;

  readonly chips: string[] = [
    'Open Chrome',
    'Open Edge',
    'Open Firefox',
    'Open Notepad',
    'Open VS Code',
    'Open Calculator',
    'System info',
    'CPU',
    'Battery',
    'Clean temp',
    'List drives',
    'Screenshot',
    'Help'
  ];

  private nextId = 1;

  constructor(
    private engine: ChatEngineService,
    private router: Router,
    readonly voice: VoiceInputService
  ) {
    addIcons({
      gridOutline,
      chatbubbleEllipsesOutline,
      appsOutline,
      timeOutline,
      settingsOutline,
      hardwareChipOutline,
      trashOutline,
      send,
      micOutline,
      stop
    });
  }

  ngOnInit(): void {
    this.loadHistory();

    if (this.messages.length === 0) {
      this.addMessage(
        'bot',
        'Hi! I can run every PC command — open/close apps, power, keyboard & mouse, files, cleanup, and system info. Type "help" to see all commands.',
        'info'
      );
    }
  }

  ngAfterViewInit(): void {
    this.scrollToBottom();
  }

  ngOnDestroy(): void {
    void this.voice.cancel();
  }

  ionViewWillLeave(): void {
    // Never keep listening on a page the user has left.
    void this.voice.cancel();
  }

  get listening(): boolean {
    return this.voice.active;
  }

  get voiceStatusText(): string {
    switch (this.voice.state()) {
      case 'starting': return 'Starting microphone…';
      case 'listening': return 'Listening… speak now. Tap ■ to stop.';
      case 'hearing': return 'Listening… tap ■ when you are done.';
      case 'processing': return 'Recognising…';
      default: return '';
    }
  }

  /**
   * Mic button: first tap starts one on-device recognition, second tap stops it.
   * The recognised text goes into the input for review; it is never sent automatically.
   */
  async toggleVoice(): Promise<void> {
    if (this.voice.active) {
      await this.voice.stop();
      return;
    }
    if (this.busy) return;

    this.voiceHint = '';
    this.voiceHintIsError = false;

    const result = await this.voice.listen();

    if (result.ok) {
      const existing = this.draft.trim();
      this.draft = existing ? `${existing} ${result.text}` : result.text;
      this.voiceHint = 'Check the text, edit it if needed, then tap send.';
      setTimeout(() => this.chatInput?.nativeElement.focus(), 50);
      return;
    }

    if (result.code !== 'cancelled') {
      this.voiceHint = result.message;
      this.voiceHintIsError = true;
    }
  }

  /** True when the last bot message is a yes/no question. */
  get awaitingConfirm(): boolean {
    const last = this.messages[this.messages.length - 1];
    return !!last && last.from === 'bot' && last.type === 'confirm' && this.engine.hasPending && !this.busy;
  }

  async send(text?: string): Promise<void> {
    const content = (text ?? this.draft).trim();
    if (!content || this.busy || this.voice.active) return;

    this.draft = '';
    this.voiceHint = '';
    this.voiceHintIsError = false;
    this.addMessage('user', content, 'info');
    this.busy = true;
    this.scrollToBottom();

    try {
      const result = await this.engine.handle(content);

      if (result.clearChat) {
        this.messages = [];
      }

      result.replies.forEach((reply) => this.addMessage('bot', reply.text, reply.type, reply.sensitive === true));
    } catch (error) {
      this.addMessage('bot', 'Something went wrong. Please try again.', 'error');
    } finally {
      this.busy = false;
      this.saveHistory();
      this.scrollToBottom();
    }
  }

  clearChat(): void {
    this.messages = [];
    this.addMessage('bot', 'Chat cleared. What should I do next?', 'info');
    this.saveHistory();
  }

  trackById(_: number, message: ChatMessage): number {
    return message.id;
  }

  onNavClick(tab: 'dashboard' | 'ai-chat' | 'control' | 'history' | 'settings'): void {
    if (tab === 'ai-chat') return;
    if (tab === 'dashboard') {
      this.router.navigate(['/dashboard']);
      return;
    }
    if (tab === 'control') {
      this.router.navigate(['/control']);
      return;
    }
    if (tab === 'history') {
      this.router.navigate(['/history']);
      return;
    }
    if (tab === 'settings') {
      this.router.navigate(['/settings']);
      return;
    }
  }

  // ============================================================
  // INTERNAL
  // ============================================================

  private addMessage(from: 'user' | 'bot', text: string, type: BotReplyType, sensitive = false): void {
    this.messages.push({ id: this.nextId++, from, text, type, time: Date.now(), ...(sensitive ? { sensitive: true } : {}) });
    this.saveHistory();
    this.scrollToBottom();
  }

  private scrollToBottom(): void {
    setTimeout(() => this.content?.scrollToBottom(250), 60);
  }

  private saveHistory(): void {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        // Private replies (clipboard text) are kept on screen but never written to storage.
        JSON.stringify(
          this.messages
            .slice(-MAX_SAVED_MESSAGES)
            .map(m => (m.sensitive ? { ...m, text: '(Clipboard text hidden - it is not saved in the chat history.)', sensitive: undefined } : m))
        )
      );
    } catch {
      /* storage full or unavailable - ignore */
    }
  }

  private loadHistory(): void {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (!stored) return;

      const parsed = JSON.parse(stored) as ChatMessage[];
      if (!Array.isArray(parsed)) return;

      this.messages = parsed;
      this.nextId = parsed.reduce((max, m) => Math.max(max, m.id), 0) + 1;
    } catch {
      this.messages = [];
    }
  }

}
