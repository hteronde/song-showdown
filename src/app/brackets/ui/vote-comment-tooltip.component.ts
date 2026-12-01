import { Component, ElementRef, Input, OnDestroy, ViewChild } from '@angular/core';

let nextCommentId = 0;

@Component({
  selector: 'app-vote-comment-tooltip',
  standalone: true,
  template: `
    <button #trigger type="button" [attr.aria-label]="label" [attr.aria-describedby]="tooltipId" [attr.popovertarget]="tooltipId"
      (pointerenter)="show()" (pointerleave)="scheduleHide()" (focus)="show()" (blur)="scheduleHide()"
      (click)="toggle($event)" (keydown.escape)="dismiss($event)">
      <span aria-hidden="true">📝</span>
    </button>
    <span #tooltip [id]="tooltipId" popover="auto" role="tooltip"
      (pointerenter)="cancelHide()" (pointerleave)="scheduleHide()" (toggle)="syncPopover()">{{ comment }}</span>
  `,
  styles: [`
    :host { display: inline-block; margin-inline-start: 4px; vertical-align: middle; }
    button { display: inline-grid; place-items: center; padding: 2px; width: 26px; height: 26px; border: 1px solid transparent; border-radius: 4px; background: transparent; cursor: pointer; font-size: 15px; line-height: 1; }
    button:hover, button:focus-visible { background: #f1eee6; border-color: #d9d6cb; }
    [popover] { box-sizing: border-box; position: fixed; inset: auto; margin: 0; width: max-content; max-width: min(300px, calc(100vw - 16px)); max-height: calc(100dvh - 16px); overflow: auto; padding: 9px 12px; border: 0; border-radius: 5px; background: #30312b; color: #fff; font: 13px/1.5 'DM Sans', sans-serif; white-space: pre-wrap; overflow-wrap: anywhere; }
  `]
})
export class VoteCommentTooltipComponent implements OnDestroy {
  @Input({required: true}) comment!: string;
  @Input() label = 'View vote comment';
  @ViewChild('trigger', {static: true}) private trigger!: ElementRef<HTMLButtonElement>;
  @ViewChild('tooltip', {static: true}) private tooltip!: ElementRef<HTMLElement>;
  readonly tooltipId = `vote-comment-${++nextCommentId}`;
  private pinned = false;
  private hideTimer?: ReturnType<typeof setTimeout>;
  private dialog: HTMLDialogElement | null = null;

  show(): void {
    this.cancelHide();
    const tooltip = this.tooltip.nativeElement;
    if (tooltip.matches(':popover-open')) return;
    const trigger = this.trigger.nativeElement;
    if (!this.dialog) {
      this.dialog = trigger.closest('dialog');
      this.dialog?.addEventListener('close', this.hide);
      this.dialog?.addEventListener('scroll', this.position);
    }
    tooltip.showPopover({source: trigger});
    this.position();
  }

  private readonly position = (): void => {
    const tooltip = this.tooltip.nativeElement;
    if (!tooltip.matches(':popover-open')) return;
    const anchor = this.trigger.nativeElement.getBoundingClientRect();
    const {width, height} = tooltip.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
    const below = anchor.bottom + 5;
    const top = below + height <= window.innerHeight - 8 ? below
      : Math.max(8, anchor.top - height - 5);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };

  scheduleHide(): void {
    if (this.pinned) return;
    this.cancelHide();
    this.hideTimer = setTimeout(() => {
      if (!this.trigger.nativeElement.matches(':focus-visible')) this.hide();
    }, 160);
  }

  cancelHide(): void {
    clearTimeout(this.hideTimer);
  }

  toggle(event: Event): void {
    event.preventDefault();
    if (this.pinned) this.hide();
    else {
      this.show();
      this.pinned = true;
    }
  }

  dismiss(event: Event): void {
    if (!this.tooltip.nativeElement.matches(':popover-open')) return;
    event.preventDefault();
    event.stopPropagation();
    this.hide();
  }

  syncPopover(): void {
    if (!this.tooltip.nativeElement.matches(':popover-open')) this.pinned = false;
  }

  private readonly hide = (): void => {
    this.cancelHide();
    this.pinned = false;
    this.tooltip.nativeElement.hidePopover();
  };

  ngOnDestroy(): void {
    this.hide();
    this.dialog?.removeEventListener('close', this.hide);
    this.dialog?.removeEventListener('scroll', this.position);
  }
}
