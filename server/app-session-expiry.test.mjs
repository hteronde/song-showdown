import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import ts from 'typescript';
import '@angular/compiler';
import * as ngrxStore from '@ngrx/store';
import * as ngrxEffects from '@ngrx/effects';
import * as rxjs from 'rxjs';
import { loadFrontendModule } from './test-support/frontend-module.mjs';

const client = await loadFrontendModule(new URL('../src/app/shared/data-access/api-client.ts', import.meta.url));
const modules = new Map();
let injectedStore;
function load(path) {
  if (modules.has(path)) return modules.get(path);
  const source = readFileSync(new URL(`../src/app/${path}.ts`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true}
  }).outputText;
  const exports = {};
  const context = createContext({
    exports, Error, URLSearchParams, AbortController, setTimeout, clearTimeout, window: {location: {hash: ''}},
    require(name) {
      if (name === '@angular/core') return {Component: () => () => {}, inject: () => injectedStore};
      if (name === '@ngrx/store') return ngrxStore;
      if (name === '@ngrx/effects') return ngrxEffects;
      if (name === 'rxjs') return rxjs;
      if (name.endsWith('api-client')) return client;
      if (name.startsWith('./app.') || name.startsWith('./state/')) {
        return load(path.startsWith('state/') ? `state/${name.slice(2)}` : name.slice(2));
      }
      return {};
    }
  });
  runInContext(compiled, context);
  modules.set(path, exports);
  return exports;
}

const {SessionActions, NavigationActions, HistoryActions} = load('state/app.actions');
const {appReducer} = load('state/app.reducer');
const {loadBracketHistory, loadBracketNavigation} = load('state/app.effects');
const user = {userId: 7, email: 'user@example.com', displayName: 'Test User', user_role: 'viewer'};

async function shell() {
  let state = appReducer(undefined, {type: 'init'});
  injectedStore = {
    selectSignal: selector => () => selector({songShowdown: state}),
    dispatch: action => { state = appReducer(state, action); }
  };
  const {AppComponent} = load('app.component');
  const app = new AppComponent({async getCurrentUser() {return null;}}, {detectChanges() {}, markForCheck() {}}, {
    url: '/history', async navigateByUrl() {}
  });
  await Promise.resolve();
  return {app, store: injectedStore};
}

test('session expiry clears the signed-in user and their shared bracket data', async () => {
  const {app, store} = await shell();
  try {
    app.acceptLogin(user);
    store.dispatch(NavigationActions.loadSucceeded({brackets: [{bracketId: 1}], hasBracketHistory: true}));
    app.toggleHistory();
    store.dispatch(HistoryActions.loadSucceeded({brackets: [{bracketId: 2}]}));
    app.password = 'temporary';
    app.confirmPassword = 'temporary';
    assert.equal(app.isSignedIn(), true);
    assert.equal(app.historyExpanded, true);

    client.apiSession.expire(client.apiSession.generation);

    assert.equal(app.authState(), 'signedOut');
    assert.equal(app.userBrackets.length, 0);
    assert.equal(app.historyBrackets.length, 0);
    assert.equal(app.hasBracketHistory, false);
    assert.equal(app.historyExpanded, false);
    assert.equal(app.password, '');
    assert.equal(app.confirmPassword, '');
    assert.equal(app.authError, 'Your session has expired. Please log in again.');
  } finally { app.ngOnDestroy(); }
});

test('the History menu uses store eligibility and shares the catalog with the History page', async () => {
  const {app, store} = await shell();
  try {
    app.toggleHistory();
    assert.equal(app.historyExpanded, false);
    store.dispatch(NavigationActions.loadSucceeded({brackets: [], hasBracketHistory: true}));
    app.toggleHistory();
    assert.equal(app.historyExpanded, true);
    assert.equal(app.historyLoading, true);
    store.dispatch(HistoryActions.loadSucceeded({brackets: [{bracketId: 42}]}));
    app.closeHistoryMenu();
    assert.equal(app.historyExpanded, false);
    assert.equal(app.historyBrackets[0].bracketId, 42);
  } finally { app.ngOnDestroy(); }
});

test('history requests share an in-flight load and discard results after sign-out', async () => {
  const actions = new rxjs.Subject();
  const requests = [], results = [];
  const api = {getBrackets(signal) {return new Promise(resolve => requests.push({signal, resolve}));}};
  const subscription = loadBracketHistory(actions, api).subscribe(action => results.push(action));
  try {
    actions.next(HistoryActions.menuOpened());
    actions.next(HistoryActions.loadRequested());
    assert.equal(requests.length, 1);
    actions.next(SessionActions.signedOut());
    assert.equal(requests[0].signal.aborted, true);
    requests[0].resolve({brackets: [{bracketId: 99}]});
    await new Promise(setImmediate);
    assert.equal(results.length, 0);

    actions.next(SessionActions.signedIn({user}));
    actions.next(HistoryActions.loadRequested());
    requests[1].resolve({brackets: [{bracketId: 42}]});
    await new Promise(setImmediate);
    assert.equal(results[0].brackets[0].bracketId, 42);
  } finally { subscription.unsubscribe(); }
});

test('navigation loads on sign-in and cancels a pending refresh on sign-out', async () => {
  const actions = new rxjs.Subject();
  let beginRequest;
  const started = new Promise(resolve => { beginRequest = resolve; });
  const results = [];
  const api = {getParticipating(signal) {
    return new Promise(resolve => beginRequest({signal, resolve}));
  }};
  const subscription = loadBracketNavigation(actions, api).subscribe(action => results.push(action));
  try {
    actions.next(SessionActions.signedIn({user}));
    const request = await started;
    actions.next(SessionActions.signedOut());
    assert.equal(request.signal.aborted, true);
    request.resolve({brackets: [{bracketId: 1}], hasBracketHistory: true});
    await new Promise(setImmediate);
    assert.equal(results.length, 0);
  } finally { subscription.unsubscribe(); }
});
