import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthApiService } from '../auth/data-access/auth-api.service';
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
}

const feedbackUrl = '/api/site-feedback';

@Component({
  selector: 'app-site-feedback-page',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './site-feedback-page.component.html',
  styleUrl: './site-feedback-page.component.css'
})
export class SiteFeedbackPageComponent implements OnInit, OnDestroy {
  kind: FeedbackKind | '' = '';
  message = '';
  sending = false;
  notice = '';
  formError = '';
  isSuper = false;
  feedback: FeedbackEntry[] = [];
  loading = false;
  hasMore = false;
  deletingId: number | null = null;
  reviewError = '';
  private readonly request = new AbortController();

  constructor(private readonly auth: AuthApiService, private readonly changeDetector: ChangeDetectorRef) {}

  async ngOnInit(): Promise<void> {
    try {
      const user = await this.auth.getCurrentUser(this.request.signal);
      if (this.request.signal.aborted) return;
      this.isSuper = user?.user_role === 'super';
      if (this.isSuper) await this.loadFeedback();
    } catch {
      // The feedback form is still available if the role check cannot be refreshed.
    }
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
      if (this.isSuper) await this.loadFeedback();
    } catch (error) {
      this.formError = apiErrorMessage(error, 'Could not send feedback.');
    } finally {
      this.sending = false;
      if (!this.request.signal.aborted) this.changeDetector.markForCheck();
    }
  }

  async loadFeedback(before?: number): Promise<void> {
    if (this.loading || this.deletingId !== null) return;
    this.loading = true;
    this.reviewError = '';
    this.changeDetector.markForCheck();
    try {
      const query = before == null ? '' : `?before=${before}`;
      const page = await apiRequest<FeedbackPage>(feedbackUrl + query, { signal: this.request.signal });
      this.feedback = before == null ? page.feedback : [...this.feedback, ...page.feedback];
      this.hasMore = page.hasMore;
    } catch (error) {
      this.reviewError = apiErrorMessage(error, 'Could not load submitted feedback.');
    } finally {
      this.loading = false;
      if (!this.request.signal.aborted) this.changeDetector.markForCheck();
    }
  }

  async deleteFeedback(entry: FeedbackEntry): Promise<void> {
    if (this.loading || this.deletingId !== null || !window.confirm('Delete this feedback submission?')) return;
    this.deletingId = entry.feedbackId;
    this.reviewError = '';
    try {
      await apiRequest(`${feedbackUrl}/${entry.feedbackId}`, { method: 'DELETE', signal: this.request.signal });
      this.feedback = this.feedback.filter(item => item.feedbackId !== entry.feedbackId);
    } catch (error) {
      this.reviewError = apiErrorMessage(error, 'Could not delete feedback.');
    } finally {
      this.deletingId = null;
      if (!this.request.signal.aborted) this.changeDetector.markForCheck();
    }
  }
}
