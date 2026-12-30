import { Directive, ElementRef, HostListener, OnDestroy } from '@angular/core';

@Directive({
  selector: '[appMatchupDialogDrag]',
  standalone: true,
  host: {
    class: 'matchup-dialog-drag-handle',
    tabindex: '0',
    'aria-description': 'Drag or use the arrow keys to move the dialog. Press Home to center it.'
  }
})
export class MatchupDialogDragDirective implements OnDestroy {
  private readonly handle: HTMLElement;
  private dialog?: HTMLDialogElement;
  private x = 0;
  private y = 0;
  private drag?: { pointerId: number; clientX: number; clientY: number; x: number; y: number };
  private readonly reset = (): void => {
    this.drag = undefined;
    this.x = this.y = 0;
    this.dialog?.style.removeProperty('translate');
  };

  constructor(element: ElementRef<HTMLElement>) {
    this.handle = element.nativeElement;
  }

  private findOpenDialog(): boolean {
    // Angular can create the handle before inserting it into the dialog.
    if (!this.dialog) {
      const dialog = this.handle.closest('dialog');
      if (!dialog?.open) return false;
      this.dialog = dialog;
      dialog.addEventListener('close', this.reset);
    }
    return this.dialog.open;
  }

  @HostListener('pointerdown', ['$event'])
  startDrag(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0 || !this.findOpenDialog()) return;
    this.drag = {pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, x: this.x, y: this.y};
    this.handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  @HostListener('pointermove', ['$event'])
  moveDrag(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.moveTo(drag.x + event.clientX - drag.clientX, drag.y + event.clientY - drag.clientY);
  }

  @HostListener('pointerup', ['$event'])
  @HostListener('pointercancel', ['$event'])
  @HostListener('lostpointercapture', ['$event'])
  endDrag(event: PointerEvent): void {
    if (this.drag?.pointerId === event.pointerId) this.drag = undefined;
  }

  @HostListener('keydown', ['$event'])
  moveWithKeyboard(event: KeyboardEvent): void {
    if (!this.findOpenDialog()) return;
    const step = event.shiftKey ? 40 : 10;
    switch (event.key) {
      case 'ArrowLeft': this.moveTo(this.x - step, this.y); break;
      case 'ArrowRight': this.moveTo(this.x + step, this.y); break;
      case 'ArrowUp': this.moveTo(this.x, this.y - step); break;
      case 'ArrowDown': this.moveTo(this.x, this.y + step); break;
      case 'Home': this.reset(); break;
      default: return;
    }
    event.preventDefault();
  }

  @HostListener('window:resize')
  keepInViewport(): void {
    if (this.x || this.y) this.moveTo(this.x, this.y);
  }

  ngOnDestroy(): void {
    this.dialog?.removeEventListener('close', this.reset);
    this.reset();
  }

  private moveTo(x: number, y: number): void {
    if (!this.dialog?.open) return;
    const bounds = this.dialog.getBoundingClientRect();
    const {clientWidth, clientHeight} = this.dialog.ownerDocument.documentElement;
    const viewportWidth = clientWidth || window.innerWidth;
    const viewportHeight = clientHeight || window.innerHeight;
    const horizontalInset = Math.min(8, Math.max(0, (viewportWidth - bounds.width) / 2));
    const verticalInset = Math.min(8, Math.max(0, (viewportHeight - bounds.height) / 2));
    this.x += Math.max(horizontalInset - bounds.left, Math.min(x - this.x, viewportWidth - horizontalInset - bounds.right));
    this.y += Math.max(verticalInset - bounds.top, Math.min(y - this.y, viewportHeight - verticalInset - bounds.bottom));
    this.dialog.style.translate = `${this.x}px ${this.y}px`;
  }
}
