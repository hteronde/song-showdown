import { createActionGroup, emptyProps, props } from '@ngrx/store';
import type { AuthUser } from '../auth/data-access/auth-api.service';
import type { UserBracketLink } from '../brackets/data-access/user-brackets-api.service';
import type { BracketHistoryInfo } from '../history/data-access/history.models';

export const SessionActions = createActionGroup({
  source: 'Session',
  events: {
    'Signed In': props<{user: AuthUser}>(),
    'Signed Out': emptyProps()
  }
});

export const NavigationActions = createActionGroup({
  source: 'Bracket Navigation',
  events: {
    'Load Succeeded': props<{brackets: UserBracketLink[]; hasBracketHistory: boolean}>(),
    'Load Failed': props<{error: string}>()
  }
});

export const HistoryActions = createActionGroup({
  source: 'Bracket History',
  events: {
    'Load Requested': emptyProps(),
    'Load Succeeded': props<{brackets: BracketHistoryInfo[]}>(),
    'Load Failed': props<{error: string}>(),
    'Menu Opened': emptyProps(),
    'Menu Closed': emptyProps()
  }
});
