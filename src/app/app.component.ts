import { bracketDisplayName } from './brackets/state/bracket-display-name';
import { apiSession } from './shared/data-access/api-client';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, inject, OnDestroy, signal, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { BracketInvitationPageComponent } from './brackets/feature/bracket-invitation-page.component';
import type { BracketsPageComponent } from './brackets/feature/brackets-page.component';
import { AuthApiService, AuthUser } from './auth/data-access/auth-api.service';
import { Store } from '@ngrx/store';
import { HistoryActions, SessionActions } from './state/app.actions';
import {
  selectActiveBrackets, selectAuthStatus, selectCanManageBrackets, selectCurrentMember,
  selectHistory, selectIsAdmin, selectIsSignedIn, selectNavigation, selectUpcomingBrackets
} from './state/app.selectors';

@Component({
  selector: 'ss-root',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, RouterLinkActive, RouterOutlet],
  templateUrl: './app.component.html'
})
export class AppComponent implements OnDestroy {
  readonly bracketDisplayName = bracketDisplayName;
  private readonly store = inject(Store);
  private readonly navigation = this.store.selectSignal(selectNavigation);
  private readonly history = this.store.selectSignal(selectHistory);
  readonly activeBrackets = this.store.selectSignal(selectActiveBrackets);
  readonly upcomingBrackets = this.store.selectSignal(selectUpcomingBrackets);
  readonly currentMember = this.store.selectSignal(selectCurrentMember);
  readonly authState = this.store.selectSignal(selectAuthStatus);
  readonly isSignedIn = this.store.selectSignal(selectIsSignedIn);
  readonly canManageBrackets = this.store.selectSignal(selectCanManageBrackets);
  readonly isAdmin = this.store.selectSignal(selectIsAdmin);

  private readonly mobileNavQuery = window.matchMedia('(max-width: 720px)');
  readonly mobileNav = signal(this.mobileNavQuery.matches);
  @ViewChild('mobileDrawer') private mobileDrawer?: ElementRef<HTMLDialogElement>;
  private readonly updateMobileNav = (event: MediaQueryListEvent) => {
    if (!event.matches) this.mobileDrawer?.nativeElement.close();
    this.mobileNav.set(event.matches);
  };

  closeMobileNavOnLink(event: MouseEvent, drawer: HTMLDialogElement): void {
    const target = event.target;
    if (target === drawer || target instanceof Element && target.closest('a[href], button.bracket-link')) drawer.close();
  }

  constructor(private readonly authApi: AuthApiService, private readonly changeDetector: ChangeDetectorRef, private readonly router: Router) {
    this.mobileNavQuery.addEventListener('change', this.updateMobileNav);
    this.removeSessionListener = apiSession.onExpired(() => {
      this.clearSignedInState();
      this.setAuthMode('login');
      this.authError = 'Your session has expired. Please log in again.';
      this.authBusy = false;
      this.changeDetector.markForCheck();
    });
    void this.restoreSession();
  }

  authMode: 'login' | 'setup' | 'forgot' | 'reset' = 'login';
  authNotice = '';
  resetToken = new URLSearchParams(window.location.hash.slice(1)).get('resetToken') || '';
  username = '';
  password = '';
  confirmPassword = '';
  authError = '';
  authBusy = false;
  get userBrackets() { return this.navigation().brackets; }
  get bracketsLoaded(): boolean { return this.navigation().loaded; }
  get bracketsError(): string { return this.navigation().error; }
  get hasBracketHistory(): boolean { return this.navigation().hasBracketHistory; }
  get historyExpanded(): boolean { return this.history().expanded; }
  get historyLoading(): boolean { return this.history().loading; }
  get historyError(): string { return this.history().error; }
  get historyBrackets() { return this.history().brackets; }

  toast = '';
  private toastTimer?: ReturnType<typeof setTimeout>;
  private removeSessionListener?: () => void;
  private bracketsPage: Pick<BracketsPageComponent, 'showList'> | null = null;

  toggleHistory(): void {
    if (!this.hasBracketHistory) return;
    this.store.dispatch(this.historyExpanded ? HistoryActions.menuClosed() : HistoryActions.menuOpened());
  }

  feedbackExpanded = false;

  closeHistoryMenu(): void {
    this.store.dispatch(HistoryActions.menuClosed());
  }

  selectPage(page: 'home' | 'history' | 'users' | 'songs' | 'playlists' | 'brackets'): void {
    if (!this.isAdmin() && (['users', 'songs', 'playlists'].includes(page) || page === 'brackets' && !this.canManageBrackets())) return;
    const routes = { home: '/home', history: '/history', users: '/manage/users', songs: '/manage/songs', playlists: '/manage/playlists', brackets: '/manage/brackets' } as const;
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
    if (this.canManageBrackets()) this.bracketsPage?.showList();
  }

  get activePage(): 'home' | 'feedback' | 'history' | 'users' | 'songs' | 'playlists' | 'brackets' {
    const path = this.router.url.split('?')[0];
    if (path === '/site-feedback' || path.startsWith('/site-feedback/')) return 'feedback';
    if (path.startsWith('/history')) return 'history';
    if (path === '/manage/users' || path.startsWith('/manage/users/')) return 'users';
    if (path === '/manage/songs' || path.startsWith('/manage/songs/')) return 'songs';
    if (path === '/manage/playlists' || path.startsWith('/manage/playlists/')) return 'playlists';
    if (path === '/manage/brackets' || path.startsWith('/manage/brackets/')) return 'brackets';
    return 'home';
  }

  get activeBracketId(): number | null {
    const match = this.router.url.match(/^\/brackets\/(\d+)/);
    return match ? Number(match[1]) : null;
  }

  get usesWideBracketLayout(): boolean {
    return this.activeBracketId !== null || /^\/history\/\d+(?:[/?#]|$)/.test(this.router.url);
  }

  get pageTitle(): string {
    if (this.activeBracketId) return bracketDisplayName(this.userBrackets.find(bracket => bracket.bracketId === this.activeBracketId));
    return ({ home: 'Home', feedback: 'Site Feedback', history: 'History', users: 'Users', songs: 'Songs', playlists: 'Playlists', brackets: 'Brackets' } as const)[this.activePage];
  }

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
    this.store.dispatch(SessionActions.signedOut());
    this.password = '';
    this.confirmPassword = '';
  }

  ngOnDestroy(): void {
    this.mobileNavQuery.removeEventListener('change', this.updateMobileNav);
    this.removeSessionListener?.();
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
      this.authMode = 'reset'; this.store.dispatch(SessionActions.signedOut()); return;
    }
    try {
      const user = await this.authApi.getCurrentUser();
      if (user) this.acceptLogin(user);
      else this.store.dispatch(SessionActions.signedOut());
    } catch (error) {
      this.store.dispatch(SessionActions.signedOut());
      this.authError = error instanceof Error ? error.message : 'The login service is unavailable.';
    } finally {
      this.changeDetector.detectChanges();
    }
  }

  private acceptLogin(user: AuthUser): void {
    apiSession.start();
    this.username = user.email;
    this.password = '';
    this.confirmPassword = '';
    this.authError = '';
    this.store.dispatch(SessionActions.signedIn({user}));
    if (!this.isAdmin() && this.router.url.startsWith('/manage/') && !(this.canManageBrackets() && this.router.url.startsWith('/manage/brackets') && !this.router.url.startsWith('/manage/brackets/new'))) void this.router.navigateByUrl('/home');
    this.changeDetector.detectChanges();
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
