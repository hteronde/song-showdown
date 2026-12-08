import { Directive, ElementRef, Input, OnChanges } from '@angular/core';

function linear(channel: number): number {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function textColor(fill: string): string {
    const rgb = Number.parseInt(fill.slice(1), 16);
    const luminance = 0.2126 * linear(rgb >> 16) + 0.7152 * linear((rgb >> 8) & 255) + 0.0722 * linear(rgb & 255);
    return luminance > 0.179 ? '#000' : '#fff';
}

@Directive({selector: '[appAlbumColors]', standalone: true})
export class AlbumColorsDirective implements OnChanges {
    @Input() appAlbumColors?: string | null;

    constructor(private readonly element: ElementRef<HTMLElement>) {}

    ngOnChanges(): void {
        const {style} = this.element.nativeElement;
        const fill = this.appAlbumColors;
        if (!fill || !/^#[0-9a-f]{6}$/i.test(fill)) {
            style.removeProperty('--song-box-fill');
            style.removeProperty('--song-box-text');
            return;
        }

        style.setProperty('--song-box-fill', fill);
        style.setProperty('--song-box-text', textColor(fill));
    }
}
