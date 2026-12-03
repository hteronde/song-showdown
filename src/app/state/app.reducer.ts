import { createReducer, on } from '@ngrx/store';
import { HistoryActions, NavigationActions, SessionActions } from './app.actions';
import { initialAppState } from './app.state';

export const appReducer = createReducer(
  initialAppState,
  on(SessionActions.signedIn, (_state, {user}) => ({
    ...initialAppState,
    session: {status: 'signedIn' as const, user}
  })),
  on(SessionActions.signedOut, () => ({
    ...initialAppState,
    session: {status: 'signedOut' as const, user: null}
  })),
  on(NavigationActions.loadSucceeded, (state, {brackets, hasBracketHistory}) => ({
    ...state,
    navigation: {brackets, hasBracketHistory, loaded: true, error: ''},
    history: hasBracketHistory || !state.history.expanded ? state.history : {...state.history, expanded: false}
  })),
  on(NavigationActions.loadFailed, (state, {error}) => ({
    ...state, navigation: {...state.navigation, error}
  })),
  on(HistoryActions.menuOpened, (state) => ({
    ...state, history: {...state.history, expanded: true, loading: true, error: ''}
  })),
  on(HistoryActions.menuClosed, (state) => ({
    ...state, history: {...state.history, expanded: false}
  })),
  on(HistoryActions.loadRequested, (state) => ({
    ...state, history: {...state.history, loading: true, error: ''}
  })),
  on(HistoryActions.loadSucceeded, (state, {brackets}) => ({
    ...state, history: {...state.history, brackets, loading: false, error: ''}
  })),
  on(HistoryActions.loadFailed, (state, {error}) => ({
    ...state, history: {...state.history, loading: false, error}
  }))
);
