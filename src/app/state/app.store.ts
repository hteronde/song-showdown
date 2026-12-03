import { makeEnvironmentProviders } from '@angular/core';
import { provideEffects } from '@ngrx/effects';
import { provideStore } from '@ngrx/store';
import { loadBracketHistory, loadBracketNavigation } from './app.effects';
import { appReducer } from './app.reducer';
import { appStateKey } from './app.state';

export function provideAppStore() {
  return makeEnvironmentProviders([
    provideStore({[appStateKey]: appReducer}),
    provideEffects({loadBracketHistory, loadBracketNavigation})
  ]);
}
