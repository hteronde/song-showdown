import { inject } from '@angular/core';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { EMPTY, Observable, catchError, exhaustMap, map, of, switchMap, takeUntil, timer } from 'rxjs';
import { UserBracketsApiService } from '../brackets/data-access/user-brackets-api.service';
import { HistoryApiService } from '../history/data-access/history-api.service';
import { apiErrorMessage } from '../shared/data-access/api-client';
import { HistoryActions, NavigationActions, SessionActions } from './app.actions';

function abortableRequest<T>(request: (signal: AbortSignal) => Promise<T>): Observable<T> {
  return new Observable(subscriber => {
    const controller = new AbortController();
    request(controller.signal).then(value => {
      subscriber.next(value);
      subscriber.complete();
    }, error => subscriber.error(error));
    return () => controller.abort();
  });
}

export const loadBracketNavigation = createEffect((
  actions = inject(Actions), api = inject(UserBracketsApiService)
) => actions.pipe(
  ofType(SessionActions.signedIn, SessionActions.signedOut),
  switchMap(action => action.type === SessionActions.signedOut.type ? EMPTY : timer(0, 15_000).pipe(
    exhaustMap(() => abortableRequest(signal => api.getParticipating(signal)).pipe(
      map(result => NavigationActions.loadSucceeded(result)),
      catchError(() => of(NavigationActions.loadFailed({error: 'Could not load your brackets. Please try again shortly.'})))
    ))
  ))
), {functional: true});

export const loadBracketHistory = createEffect((
  actions = inject(Actions), api = inject(HistoryApiService)
) => actions.pipe(
  ofType(HistoryActions.loadRequested, HistoryActions.menuOpened),
  exhaustMap(() => abortableRequest(signal => api.getBrackets(signal)).pipe(
    map(result => HistoryActions.loadSucceeded(result)),
    catchError(error => of(HistoryActions.loadFailed({error: apiErrorMessage(error, 'Could not load bracket history.')}))),
    takeUntil(actions.pipe(ofType(SessionActions.signedIn, SessionActions.signedOut)))
  ))
), {functional: true});
