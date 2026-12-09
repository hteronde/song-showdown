import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { apiErrorMessage, apiRequest } from '../shared/data-access/api-client';

type FeedbackKind = 'complaint' | 'suggestion';
interface FeedbackEntry {
  feedbackId: number;
  kind: FeedbackKind;
  message: string;
  authorName: string;
  createdAt: string;
}
interface FeedbackPage {
  feedback: FeedbackEntry[];
  hasMore: boolean;
  snapshotAt: string | null;
}

const feedbackUrl = '/api/site-feedback';

@Component({
  selector: 'app-site-feedback-page',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './site-feedback-page.component.html',
  styleUrl: './site-feedback-page.component.css'
})
export class SiteFeedbackPageComponent implements OnInit, OnDestroy {
  kind: FeedbackKind | '' = '';
  message = '';
  sending = false;
  notice = '';
  formError = '';
  readonly showList: boolean;
  readonly archived: boolean;
  feedback: FeedbackEntry[] = [];
  loading = false;
  hasMore = false;
  updating = false;
  reviewNotice = '';
  through: number | undefined;
  private snapshotAt: string | null = null;
  private readonly selectedIds = new Set<number>();
  reviewError = '';
  private readonly request = new AbortController();

  constructor(route: ActivatedRoute, private readonly changeDetector: ChangeDetectorRef) {
    const view = route.snapshot.data['view'];
    this.archived = view === 'archive';
    this.showList = this.archived || view === 'list';
  }

  ngOnInit(): void {
    if (this.showList) void this.loadFeedback();
  }

  ngOnDestroy(): void {
    this.request.abort();
  }

  async submit(): Promise<void> {
    const message = this.message.trim();
    if (this.sending || !this.kind || !message || message.length > 2000) return;
    this.sending = true;
    this.notice = '';
    this.formError = '';
    try {
      await apiRequest(feedbackUrl, { method: 'POST', json: { kind: this.kind, message }, signal: this.request.signal });
      if (this.request.signal.aborted) return;
      this.notice = 'Thanks for sending your feedback.';
      this.kind = '';
      this.message = '';
    } catch (error) {
      this.formError = apiErrorMessage(error, 'Could not send feedback.');
    } finally {
      this.sending = false;
      if (!this.request.signal.aborted) this.changeDetector.markForCheck();
    }
  }

  async loadFeedback(before?: number): Promise<void> {
    if (this.loading || this.updating) return;
    this.loading = true;
    this.reviewError = '';
    this.changeDetector.markForCheck();
    try {
      const query = new URLSearchParams();
      if (this.archived) query.set('archived', '1');
      if (before != null) {
        query.set('before', String(before));
        if (this.archived && this.snapshotAt) query.set('snapshotAt', this.snapshotAt);
      }
      const page = await apiRequest<FeedbackPage>(feedbackUrl + '?' + query, { signal: this.request.signal });
      if (before == null) {
        this.snapshotAt = page.snapshotAt;
        this.selectAll(false);
      }
      this.feedback = before == null ? page.feedback : [...this.feedback, ...page.feedback];
      this.hasMore = page.hasMore;
    } catch (error) {
      this.reviewError = apiErrorMessage(error, 'Could not load submitted feedback.');
    } finally {
      this.loading = false;
      if (!this.request.signal.aborted) this.changeDetector.markForCheck();
    }
  }

  get actionLabel(): string { return this.archived ? 'Delete' : 'Archive'; }

  get hasSelection(): boolean {
    return this.through === undefined ? this.selectedIds.size > 0
      : this.hasMore || this.feedback.some(entry => this.isSelected(entry.feedbackId));
  }

  isSelected(id: number): boolean {
    return this.through === undefined ? this.selectedIds.has(id) : id <= this.through && !this.selectedIds.has(id);
  }

  selectAll(checked: boolean): void {
    this.selectedIds.clear();
    this.through = checked ? this.feedback[0]?.feedbackId : undefined;
  }

  toggleSelection(id: number, checked: boolean): void {
    if (checked === (this.through !== undefined)) this.selectedIds.delete(id);
    else this.selectedIds.add(id);
  }

  async updateFeedback(id?: number): Promise<void> {
    if (this.loading || this.updating || (id === undefined && !this.hasSelection)) return;
    const selection = id === undefined
      ? { ids: [...this.selectedIds], through: this.through, snapshotAt: this.snapshotAt }
      : { ids: [id] };
    if (this.archived && !window.confirm(id === undefined
      ? 'Permanently delete the selected feedback?'
      : 'Permanently delete this feedback submission?')) return;

    this.updating = true;
    this.reviewNotice = '';
    this.reviewError = '';
    try {
      const action = this.archived ? 'delete' : 'archive';
      const { affected } = await apiRequest<{ affected: number }>(`${feedbackUrl}/${action}`,
        { method: 'POST', json: selection, signal: this.request.signal });
      if (this.request.signal.aborted) return;
      this.reviewNotice = `${affected} feedback ${affected === 1 ? 'submission' : 'submissions'} ${this.archived ? 'deleted' : 'archived'}.`;
      this.selectAll(false);
      this.updating = false;
      await this.loadFeedback();
    } catch (error) {
      this.reviewError = apiErrorMessage(error, `Could not ${this.actionLabel.toLowerCase()} feedback.`);
    } finally {
      this.updating = false;
      if (!this.request.signal.aborted) this.changeDetector.markForCheck();
    }
  }
}
