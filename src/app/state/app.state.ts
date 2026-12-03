import type { AuthUser } from '../auth/data-access/auth-api.service';
import type { UserBracketLink } from '../brackets/data-access/user-brackets-api.service';
import type { BracketHistoryInfo } from '../history/data-access/history.models';

export const appStateKey = 'songShowdown';

export interface AppState {
  session: {
    status: 'checking' | 'signedOut' | 'signedIn';
    user: AuthUser | null;
  };
  navigation: {
    brackets: UserBracketLink[];
    loaded: boolean;
    error: string;
    hasBracketHistory: boolean;
  };
  history: {
    brackets: BracketHistoryInfo[];
    loading: boolean;
    error: string;
    expanded: boolean;
  };
}

export const initialAppState: AppState = {
  session: {status: 'checking', user: null},
  navigation: {brackets: [], loaded: false, error: '', hasBracketHistory: false},
  history: {brackets: [], loading: false, error: '', expanded: false}
};
