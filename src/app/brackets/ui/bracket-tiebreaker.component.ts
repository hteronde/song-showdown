import { Component, Input } from '@angular/core';
import type { TiebreakerOption } from '../data-access/bracket.model';

@Component({
  selector: 'app-bracket-tiebreaker',
  standalone: true,
  template: `
    @if (method) {
      @if (asStat) {
        <span class="stat-label">TIEBREAKER METHOD</span>
        <strong>{{ labels[method] }}</strong>
      } @else {
        <div class="tiebreaker">
          <span>Tiebreaker Method</span>
          <strong>{{ labels[method] }}</strong>
        </div>
      }
    }
  `,
  styles: [`
    :host { display: block; }
    :host(.stat-cell) { display: flex; }
    .tiebreaker { display: inline-flex; flex-wrap: wrap; gap: 4px 8px; align-items: baseline; padding: 6px 10px; border: 1px solid #e2dbce; border-radius: 4px; background: #f1eee6; color: #51473b; font-size: 12px; }
    strong { color: #30312b; }
  `]
})
export class BracketTiebreakerComponent {
  @Input() method?: TiebreakerOption;
  @Input() asStat = false;

  protected readonly labels: Record<TiebreakerOption, string> = {
    random: 'Random draw',
    speed: 'Speed (online voting)',
    seed: 'Higher-ranked seed',
    seed_low: 'Lower-ranked seed',
    admin_pick: 'Admin pick'
  };
}
