import { bracketDisplayName } from './brackets/state/bracket-display-name';
import { apiSession } from './shared/data-access/api-client';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { BracketInvitationPageComponent } from './brackets/feature/bracket-invitation-page.component';
import type { BracketsPageComponent } from './brackets/feature/brackets-page.component';
import { FamilyMember } from './family-members/data-access/family-member.model';
import { AuthApiService, AuthUser } from './auth/data-access/auth-api.service';
import { HistoryApiService } from './history/data-access/history-api.service';
import type { BracketHistoryInfo } from './history/data-access/history.models';
import { UserBracketLink, UserBracketsApiService } from './brackets/data-access/user-brackets-api.service';

@Component({
  selector: 'ss-root',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, RouterLinkActive, RouterOutlet],
  templateUrl: './app.component.html'
})
export class AppComponent implements OnDestroy {
    readonly bracketDisplayName = bracketDisplayName;
  constructor(private readonly authApi: AuthApiService, private readonly changeDetector: ChangeDetectorRef, private readonly router: Router, private readonly userBracketsApi: UserBracketsApiService, private readonly historyApi: HistoryApiService) {
    this.removeSessionListener = apiSession.onExpired(() => {
      this.clearSignedInState();
      this.setAuthMode('login');
      this.authError = 'Your session has expired. Please log in again.';
      this.authBusy = false;
      this.changeDetector.markForCheck();
    });
    void this.restoreSession();
  }

  currentMember: FamilyMember = { id: 'you', name: 'Family member', initials: 'FM', color: '#c47d51' };
  authUser: AuthUser | null = null;
  authState: 'checking' | 'signedOut' | 'signedIn' = 'checking';
  authMode: 'login' | 'setup' | 'forgot' | 'reset' = 'login';
  authNotice = '';
  resetToken = new URLSearchParams(window.location.hash.slice(1)).get('resetToken') || '';
  username = '';
  password = '';
  confirmPassword = '';
  authError = '';
  authBusy = false;
  userBrackets: UserBracketLink[] = [];
  get activeBrackets(): UserBracketLink[] { return this.userBrackets.filter(bracket => bracket.navigationStatus !== 'upcoming'); }
  get upcomingBrackets(): UserBracketLink[] { return this.userBrackets.filter(bracket => bracket.navigationStatus === 'upcoming').sort((a, b) => new Date(a.startAt!).getTime() - new Date(b.startAt!).getTime()); }
  bracketsLoaded = false;
  bracketsError = '';
  hasBracketHistory = false;
  historyExpanded = false;
  historyLoading = false;
  historyError = '';
  historyBrackets: BracketHistoryInfo[] = [];
  private historyController?: AbortController;

  toast = '';
  private toastTimer?: ReturnType<typeof setTimeout>;
  private bracketLoadVersion = 0;
  private bracketRefreshTimer?: ReturnType<typeof setInterval>;
  private removeSessionListener?: () => void;
  private bracketsPage: Pick<BracketsPageComponent, 'showList'> | null = null;

  async toggleHistory(): Promise<void> {
    if (!this.hasBracketHistory) return;
    if (this.historyExpanded) {
      this.closeHistoryMenu();
      return;
    }

    const controller = this.historyController = new AbortController();
    this.historyExpanded = true;
    this.historyLoading = true;
    this.historyError = '';
    this.historyBrackets = [];
    try {
      const {brackets} = await this.historyApi.getBrackets(controller.signal);
      if (!controller.signal.aborted) this.historyBrackets = brackets;
    } catch {
      if (!controller.signal.aborted) this.historyError = 'Could not load bracket history.';
    } finally {
      if (!controller.signal.aborted) {
        this.historyLoading = false;
        this.changeDetector.markForCheck();
      }
    }
  }

  closeHistoryMenu(): void {
    this.historyController?.abort();
    this.historyController = undefined;
    this.historyExpanded = false;
    this.historyLoading = false;
  }

  selectPage(page: 'home' | 'history' | 'familyMembers' | 'songs' | 'playlists' | 'brackets'): void {
    if (!this.isAdmin && (['familyMembers', 'songs', 'playlists'].includes(page) || page === 'brackets' && !this.canManageBrackets)) return;
    const routes = { home: '/home', history: '/history', familyMembers: '/manage/family-members', songs: '/manage/songs', playlists: '/manage/playlists', brackets: '/manage/brackets' } as const;
    void this.router.navigateByUrl(routes[page]);
  }

  onRouteActivate(component: unknown): void {
    this.bracketsPage = component !== null && typeof component === 'object'
      && 'showList' in component && typeof component.showList === 'function'
      ? component as Pick<BracketsPageComponent, 'showList'> : null;
    if (component instanceof BracketInvitationPageComponent) {
      component.toastMessage.subscribe(message => this.showToast(message));

    }
  }

  showBracketsList(): void {
    if (this.canManageBrackets) this.bracketsPage?.showList();
  }

  get activePage(): 'home' | 'history' | 'familyMembers' | 'songs' | 'playlists' | 'brackets' {
    const path = this.router.url.split('?')[0];
    if (path.startsWith('/history')) return 'history';
    if (path === '/manage/family-members' || path.startsWith('/manage/family-members/')) return 'familyMembers';
    if (path === '/manage/songs' || path.startsWith('/manage/songs/')) return 'songs';
    if (path === '/manage/playlists' || path.startsWith('/manage/playlists/')) return 'playlists';
    if (path === '/manage/brackets' || path.startsWith('/manage/brackets/')) return 'brackets';
    return 'home';
  }

  get activeBracketId(): number | null {
    const match = this.router.url.match(/^\/brackets\/(\d+)/);
    return match ? Number(match[1]) : null;
  }

  get pageTitle(): string {
    if (this.activeBracketId) return bracketDisplayName(this.userBrackets.find(bracket => bracket.bracketId === this.activeBracketId));
    return ({ home: 'Home', history: 'History', familyMembers: 'Family members', songs: 'Songs', playlists: 'Playlists', brackets: 'Brackets' } as const)[this.activePage];
  }

  get isSignedIn(): boolean { return this.authState === 'signedIn' && this.authUser !== null; }
  get canManageBrackets(): boolean { return this.isAdmin || !!this.authUser?.canManageBrackets; }
  get isAdmin(): boolean { return this.authUser?.user_role === 'super'; }

  async submitAuth(): Promise<void> {
    if (this.authBusy) return;
    this.authError = '';
    this.authNotice = '';
    if (this.authMode !== 'login') {
      if (this.authMode === 'reset' && (this.password.length < 8 || this.password !== this.confirmPassword)) {
        this.authError = 'Use at least 8 characters and make sure the passwords match.'; return;
      }
      this.authBusy = true;
      try {
        if (this.authMode !== 'reset') {
          if (!this.username.trim()) { this.authError = 'Enter your email address.'; return; }
          await this.authApi.requestPasswordReset(this.username);
          this.authNotice = 'If an account matches that email, you’ll receive a password link. Check your inbox and spam folder. The link expires in 30 minutes.';
        } else {
          await this.authApi.resetPassword(this.resetToken, this.password);
          this.setAuthMode('login');
          this.authNotice = 'Password saved. Log in to continue.';
        }
      } catch (error) { this.authError = error instanceof Error ? error.message : 'Could not reset your password.'; }
      finally { this.authBusy = false; this.changeDetector.detectChanges(); }
      return;
    }
    if (!this.username.trim() || !this.password) {
      this.authError = 'Enter your email and password.';
      return;
    }
    this.authBusy = true;
    try {
      const user = await this.authApi.signIn(this.username, this.password);
      this.acceptLogin(user);
    } catch (error) {
      this.authError = error instanceof Error ? error.message : 'Could not sign in.';
    } finally { this.authBusy = false; this.changeDetector.detectChanges(); }
  }

  async logout(): Promise<void> {
    this.authBusy = true;
    try { await this.authApi.signOut(); }
    catch (error) { this.showToast(error instanceof Error ? error.message : 'Could not contact the login service.'); }
    finally {
      apiSession.end();
      this.clearSignedInState();
      void this.router.navigateByUrl('/home');
      this.authBusy = false;
      this.changeDetector.detectChanges();
    }
  }

  private clearSignedInState(): void {
    this.authUser = null;
    this.authState = 'signedOut';
    this.bracketLoadVersion++;
    if (this.bracketRefreshTimer) clearInterval(this.bracketRefreshTimer);
    this.bracketRefreshTimer = undefined;
    this.userBrackets = [];
    this.hasBracketHistory = false;
    this.closeHistoryMenu();
    this.historyBrackets = [];
    this.historyError = '';
    this.bracketsLoaded = false;
    this.bracketsError = '';
    this.password = '';
    this.confirmPassword = '';
  }

  ngOnDestroy(): void {
    this.removeSessionListener?.();
    this.closeHistoryMenu();
    if (this.bracketRefreshTimer) clearInterval(this.bracketRefreshTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    apiSession.end();
  }

  setAuthMode(mode: 'login' | 'setup' | 'forgot' | 'reset'): void {
    if (this.authMode === 'reset' && mode !== 'reset') {
      this.resetToken = '';
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    this.authMode = mode;
    this.authNotice = '';
    this.authError = '';
    this.password = '';
    this.confirmPassword = '';
  }

  private async restoreSession(): Promise<void> {
    if (this.resetToken) {
      this.authMode = 'reset'; this.authState = 'signedOut'; return;
    }
    try {
      const user = await this.authApi.getCurrentUser();
      if (user) this.acceptLogin(user);
      else this.authState = 'signedOut';
    } catch (error) {
      this.authState = 'signedOut';
      this.authError = error instanceof Error ? error.message : 'The login service is unavailable.';
    } finally {
      this.changeDetector.detectChanges();
    }
  }

  private acceptLogin(user: AuthUser): void {
    apiSession.start();
    this.authUser = user;
    const parts = user.displayName.trim().split(/\s+/).filter(Boolean);
    this.currentMember = {
      id: 'you',
      name: user.displayName,
      initials: parts.slice(0, 2).map(part => part[0].toUpperCase()).join('') || 'FM',
      color: '#c47d51'
    };
    this.username = user.email;
    this.password = '';
    this.confirmPassword = '';
    this.authError = '';
    this.authState = 'signedIn';
    void this.loadUserBrackets();
    if (this.bracketRefreshTimer) clearInterval(this.bracketRefreshTimer);
    this.bracketRefreshTimer = setInterval(() => {
      if (this.isSignedIn) void this.loadUserBrackets();
    }, 15_000);
    if (!this.isAdmin && this.router.url.startsWith('/manage/') && !(this.canManageBrackets && this.router.url.startsWith('/manage/brackets') && !this.router.url.startsWith('/manage/brackets/new'))) void this.router.navigateByUrl('/home');
    this.changeDetector.detectChanges();
  }

  private async loadUserBrackets(): Promise<void> {
    const version = ++this.bracketLoadVersion;
    try {
      const {brackets, hasBracketHistory} = await this.userBracketsApi.getParticipating();
      if (version === this.bracketLoadVersion && this.isSignedIn) {
        this.userBrackets = brackets;
        this.hasBracketHistory = hasBracketHistory;
        if (!hasBracketHistory && this.historyExpanded) this.closeHistoryMenu();
        this.bracketsLoaded = true;
        this.bracketsError = '';
      }
    } catch {
      if (version === this.bracketLoadVersion && this.isSignedIn) this.bracketsError = 'Could not load your brackets. Please try again shortly.';
    } finally {
      this.changeDetector.markForCheck();
    }
  }

  showToast(message: string): void {
    this.toast = message;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.changeDetector.markForCheck();
    this.toastTimer = setTimeout(() => {
      this.toast = '';
      this.changeDetector.markForCheck();
    }, 2400);
  }
}
