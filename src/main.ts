import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter,withInMemoryScrolling } from '@angular/router';
import { AppComponent } from './app/app.component';
import { provideAppStore } from './app/state/app.store';
import { appRoutes } from './app/app.routes';

bootstrapApplication(AppComponent, { providers: [provideAppStore(), provideRouter(appRoutes,withInMemoryScrolling({scrollPositionRestoration:'enabled'}))] }).catch(error => console.error(error));
