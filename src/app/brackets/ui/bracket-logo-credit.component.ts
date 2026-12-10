import { Component, input } from '@angular/core';
import { BracketLogoAttribution } from '../data-access/bracket.model';

@Component({
  selector: 'app-bracket-logo-credit',
  standalone: true,
  template: `
    @if (attribution(); as details) {
      @if (details.imageUrl === logoUrl()) {
        <small class="logo-credit">
          <a [href]="details.sourceUrl" target="_blank" rel="noopener noreferrer">{{ details.title || 'Wikimedia Commons artwork' }}</a>
          @if (details.creator) { · {{ details.creator }} }
          @if (details.credit && details.credit !== details.creator) { · {{ details.credit }} }
          @if (details.licenseUrl) {
            · <a [href]="details.licenseUrl" target="_blank" rel="noopener noreferrer">{{ details.licenseName || 'License' }}</a>
          } @else if (details.licenseName) { · {{ details.licenseName }} }
        </small>
      }
    }
  `,
  styles: [`
    .logo-credit {
      display: block;
      margin-top: 4px;
      color: #514c42;
      font-size: 11px;
      line-height: 1.4;
      overflow-wrap: anywhere;
    }
    a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
  `]
})
export class BracketLogoCreditComponent {
  readonly attribution = input<BracketLogoAttribution | null>();
  readonly logoUrl = input<string | null>();
}
