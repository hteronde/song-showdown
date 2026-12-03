import { createFeatureSelector, createSelector } from '@ngrx/store';
import { appStateKey, type AppState } from './app.state';

const selectApp = createFeatureSelector<AppState>(appStateKey);
const selectSession = createSelector(selectApp, state => state.session);
export const selectAuthStatus = createSelector(selectSession, session => session.status);
export const selectAuthUser = createSelector(selectSession, session => session.user);
export const selectIsSignedIn = createSelector(selectSession, ({status, user}) => status === 'signedIn' && user !== null);
export const selectIsAdmin = createSelector(selectAuthUser, user => user?.user_role === 'super');
export const selectCanManageBrackets = createSelector(selectIsAdmin, selectAuthUser, (isAdmin, user) =>
  isAdmin || !!user?.canManageBrackets
);
export const selectCurrentMember = createSelector(selectAuthUser, user => {
  const name = user?.displayName ?? 'Family member';
  const initials = name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join('') || 'FM';
  return {id: 'you', name, initials, color: '#c47d51'};
});

export const selectNavigation = createSelector(selectApp, state => state.navigation);
const selectUserBrackets = createSelector(selectNavigation, navigation => navigation.brackets);
export const selectActiveBrackets = createSelector(selectUserBrackets, brackets =>
  brackets.filter(bracket => bracket.navigationStatus !== 'upcoming')
);
export const selectUpcomingBrackets = createSelector(selectUserBrackets, brackets =>
  brackets.filter(bracket => bracket.navigationStatus === 'upcoming')
    .sort((a, b) => new Date(a.startAt!).getTime() - new Date(b.startAt!).getTime())
);
export const selectHistory = createSelector(selectApp, state => state.history);
