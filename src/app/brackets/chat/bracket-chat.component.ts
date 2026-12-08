import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, HostListener, Input, OnChanges, OnDestroy, SimpleChanges, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiError, apiErrorMessage, apiRequest } from '../../shared/data-access/api-client';

interface ChatMessage {
  messageId: number;
  authorName: string;
  createdAt: string;
  body: string;
  isOwn: boolean;
}

interface ChatReadState {
  lastReadMessageId: number;
  latestMessageId: number;
  unreadCount: number;
}

interface ChatPage extends ChatReadState {
  messages: ChatMessage[];
  hasMore: boolean;
}

@Component({
  selector: 'app-bracket-chat',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './bracket-chat.component.html',
  styleUrl: './bracket-chat.component.css'
})
export class BracketChatComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) bracketId!: number;
  @Input({ required: true }) bracketName!: string;
  @ViewChild('timeline', { static: true }) timeline!: ElementRef<HTMLElement>;
  open = false;
  unreadCount = 0;
  messages: ChatMessage[] = [];
  draft = '';
  loaded = false;
  hasOlder = false;
  loadingOlder = false;
  sending = false;
  loadError = '';
  sendError = '';
  private reading = false;
  private refreshQueued = false;
  private markingRead = false;
  private lastReadMessageId = 0;
  private latestMessageId = 0;
  private pendingSend: { body: string; clientMessageId: string } | null = null;
  private requests = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private events?: EventSource;

  constructor(private readonly changeDetector: ChangeDetectorRef) {}

  private get chatUrl(): string {
    return `/api/brackets/${this.bracketId}/chat`;
  }

  get hasUnread(): boolean {
    return this.unreadCount > 0;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['bracketId']) return;
    this.ngOnDestroy();
    this.requests = new AbortController();
    this.open = false;
    this.reading = false;
    this.refreshQueued = false;
    this.markingRead = false;
    this.loadingOlder = false;
    this.sending = false;
    this.loadError = '';
    this.sendError = '';
    this.clearChat();
    void this.refresh();
    this.events = new EventSource(this.chatUrl + '/events', { withCredentials: true });
    this.events.onopen = () => { void this.refresh(); };
    this.events.addEventListener('chat-change', () => { void this.refresh(); });
    // Keep other server instances and networks that buffer streams up to date.
    this.timer = setInterval(() => { if (!document.hidden) void this.refresh(); }, 4_000);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
    this.events?.close();
    this.requests.abort();
  }

  toggle(open: boolean): void {
    this.open = open;
    if (!open) return;
    const view = this.timeline.nativeElement;
    view.scrollTop = view.scrollHeight;
    void this.refresh();
  }

  @HostListener('document:visibilitychange')
  refreshOnReturn(): void {
    if (!document.hidden) void this.refresh();
  }

  private async refresh(): Promise<void> {
    const signal = this.requests.signal;
    if (signal.aborted) return;
    if (this.reading || this.loadingOlder) {
      this.refreshQueued = true;
      return;
    }
    this.refreshQueued = false;
    const wasOpen = this.open;
    this.reading = true;
    try {
      if (!wasOpen) {
        const state = await apiRequest<ChatReadState>(this.chatUrl + '?unread=1', { signal });
        if (!signal.aborted) this.updateReadState(state);
        return;
      }
      const last = this.messages.at(-1)?.messageId;
      const page = await this.read(last === undefined ? '' : `?after=${last}`, signal);
      if (signal.aborted) return;
      const view = this.timeline.nativeElement;
      const atBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 48;
      this.messages = [...this.messages, ...page.messages];
      this.updateReadState(page);
      if (last === undefined) this.hasOlder = page.hasMore;
      this.loaded = true;
      this.loadError = '';
      this.changeDetector.detectChanges();
      if (atBottom && this.open) {
        view.scrollTop = view.scrollHeight;
        void this.markVisibleMessagesRead();
      }
    } catch (error) {
      if (!signal.aborted) this.handleLoadError(error, 'Could not load bracket chat.');
    } finally {
      if (!signal.aborted) {
        this.reading = false;
        this.changeDetector.markForCheck();
        if (this.refreshQueued || (!wasOpen && this.open)) void this.refresh();
      }
    }
  }

  async loadOlder(): Promise<void> {
    const signal = this.requests.signal;
    const first = this.messages[0]?.messageId;
    if (!first || this.reading || this.loadingOlder) return;
    this.loadingOlder = true;
    try {
      const page = await this.read(`?before=${first}`, signal);
      if (signal.aborted) return;
      const view = this.timeline.nativeElement;
      const previousHeight = view.scrollHeight;
      const previousTop = view.scrollTop;
      this.messages = [...page.messages, ...this.messages];
      this.hasOlder = page.hasMore;
      this.updateReadState(page);
      this.loadError = '';
      this.changeDetector.detectChanges();
      view.scrollTop = previousTop + view.scrollHeight - previousHeight;
    } catch (error) {
      if (!signal.aborted) this.handleLoadError(error, 'Could not load older messages.');
    } finally {
      if (!signal.aborted) {
        this.loadingOlder = false;
        this.changeDetector.markForCheck();
        if (this.refreshQueued) void this.refresh();
      }
    }
  }

  async send(): Promise<void> {
    const body = this.draft.trim();
    const signal = this.requests.signal;
    if (this.sending || !this.loaded || !body || body.length > 2000) return;
    if (this.pendingSend?.body !== body) this.pendingSend = { body, clientMessageId: crypto.randomUUID() };
    this.sending = true;
    this.sendError = '';
    try {
      await apiRequest(this.chatUrl, { method: 'POST', json: this.pendingSend, signal });
      if (signal.aborted) return;
      this.pendingSend = null;
      this.draft = '';
      const view = this.timeline.nativeElement;
      view.scrollTop = view.scrollHeight;
      await this.refresh();
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof ApiError && error.status === 404) this.clearChat();
        this.sendError = apiErrorMessage(error, 'Could not send your message.');
      }
    } finally {
      if (!signal.aborted) {
        this.sending = false;
        this.changeDetector.markForCheck();
      }
    }
  }

  async markVisibleMessagesRead(): Promise<void> {
    if (!this.open || document.hidden || !this.hasUnread || this.markingRead) return;
    const view = this.timeline.nativeElement;
    const messageId = this.messages.at(-1)?.messageId;
    if (!messageId || messageId <= this.lastReadMessageId ||
        view.scrollHeight - view.scrollTop - view.clientHeight >= 48) return;

    const signal = this.requests.signal;
    this.markingRead = true;
    try {
      const state = await apiRequest<ChatReadState>(this.chatUrl, { method: 'PUT', json: { messageId }, signal });
      if (!signal.aborted) this.updateReadState(state);
    } catch (error) {
      if (!signal.aborted && error instanceof ApiError && error.status === 404) {
        this.handleLoadError(error, 'Could not access bracket chat.');
      }
    } finally {
      if (!signal.aborted) {
        this.markingRead = false;
        this.changeDetector.markForCheck();
      }
    }
  }

  private updateReadState(state: ChatReadState): void {
    if (state.lastReadMessageId < this.lastReadMessageId || state.latestMessageId < this.latestMessageId) return;
    this.lastReadMessageId = state.lastReadMessageId;
    this.latestMessageId = state.latestMessageId;
    this.unreadCount = state.unreadCount;
  }

  private read(query: string, signal: AbortSignal): Promise<ChatPage> {
    return apiRequest<ChatPage>(this.chatUrl + query, { signal });
  }

  private handleLoadError(error: unknown, fallback: string): void {
    if (error instanceof ApiError && error.status === 404) this.clearChat();
    this.loadError = apiErrorMessage(error, fallback);
  }

  private clearChat(): void {
    this.lastReadMessageId = 0;
    this.latestMessageId = 0;
    this.unreadCount = 0;
    this.messages = [];
    this.hasOlder = false;
    this.loaded = false;
    this.draft = '';
    this.pendingSend = null;
  }
}
