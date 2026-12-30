import { BracketLogoCreditComponent } from '../ui/bracket-logo-credit.component';
import { bracketDisplayName } from '../state/bracket-display-name';
import { SessionDateFieldsComponent } from '../ui/session-date-fields.component';
import { ResumeBracketDialogComponent } from '../ui/resume-bracket-dialog.component';
import { BracketEmailComposerComponent } from '../ui/bracket-email-composer.component';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import { ApiError, apiErrorMessage } from '../../shared/data-access/api-client';
import { BracketFieldErrors, enteredSongCount, validateBracketSettings } from '../state/bracket-settings';
import { canReorderSong, reorderSong, seedGroupSongs, seedAssignmentError } from '../state/song-editing';
import { ParticipantEditor } from '../state/participant-editor';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Location } from '@angular/common';
import { Subscription } from 'rxjs';
import { SessionSettings, previewSessionSchedule, sessionTimingKey, durationMinutes, sessionDateInput, sessionEditorRows, sessionSchedulePayload, summarizeFinaleSessions } from './session-schedule';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BracketsApiService, CommonsLogo, InvitationParticipant, SpotifyAlbumTrack, SpotifyTrack, YouTubeVideo } from '../data-access/brackets-api.service';
import { SessionPlaylist, BracketSession, BracketSessionsData, BracketInput, BracketLogoAttribution, MedleyTrack, BracketParticipant, BracketRecord, BracketSong, TiebreakerOption, RandomizationMode } from '../data-access/bracket.model';
type SongSlot = {
    query: string;
    song: BracketSong | null;
    youtubeRequest?: AbortController;
    youtubeVideos?: YouTubeVideo[];
    youtubeMessage?: string;
};

type RestartSchedule = { startAt: string; finaleAt: string | null };

@Component({
    selector: 'app-brackets-page', standalone: true, imports: [BracketLogoCreditComponent, RouterLink, SessionDateFieldsComponent, ResumeBracketDialogComponent, CommonModule, FormsModule, BracketEmailComposerComponent],
    templateUrl: './brackets-page.component.html', styleUrls: ['./brackets-page.component.css']
})
export class BracketsPageComponent implements OnInit, OnDestroy {
    readonly bracketDisplayName = bracketDisplayName;
    constructor(private readonly authApi: AuthApiService, private readonly route: ActivatedRoute, private readonly router: Router, private readonly location: Location, private readonly bracketsApi: BracketsApiService, private readonly changeDetector: ChangeDetectorRef) { }
    brackets: BracketRecord[] = [];
    members: BracketParticipant[] = [];
    loading = true;
    saving = false;
    error = '';
    success = '';
    private currentEditingId: number | null = null;
    get editingId(): number | null { return this.currentEditingId; }
    set editingId(id: number | null) {
        this.currentEditingId = id;
        if (id !== null && this.pageMode === 'add')
            this.location.replaceState(`/manage/brackets/${id}/edit`);
    }
    get pageMode(): 'list' | 'add' | 'edit' { return this.route.snapshot.data['pageMode'] ?? 'list'; }
    readonly wizardSteps = [
        'Bracket details',
        'Songs',
        'Matchup and voting rules',
        'Sessions',
        'Participants and emails',
        'Playlists'
    ];
    wizardStep = 0;
    @ViewChild('bracketForm') private bracketForm?: ElementRef<HTMLElement>;
    goToWizardStep(step: number): void {
        if (this.pageMode !== 'add' || step === this.wizardStep)
            return;
        this.wizardStep = step;
        requestAnimationFrame(() => {
            this.bracketForm?.nativeElement.querySelector<HTMLElement>('.bracket-form-section:not([hidden]) > h3')?.focus();
        });
    }
    private routeSubscription?: Subscription;
    private readController = new AbortController();
    formOpen = false;
    showValidationErrors = false;
    validationBannerDismissed = false;
    get formErrorMessage(): string { return this.error || (this.showValidationErrors && !this.validationBannerDismissed ? Object.values(this.fieldErrors).join(' ') : ''); }
    dismissFormError(): void { this.error = ''; this.validationBannerDismissed = true; }
    fieldErrors: BracketFieldErrors = {};
    logoUrl = '';
    logoAttribution: BracketLogoAttribution | null = null;

    updateManualLogoUrl(value: string): void {
        this.logoUrl = value;
        if (this.logoAttribution?.imageUrl !== value.trim()) this.logoAttribution = null;
    }

    private completedBracketBaseline: string | null = null;

    private completedBracketSettings(): string {
        const { logoUrl, logoAttribution, sessionScheduleRevision, ...settings } = this.bracketInput();
        return JSON.stringify(settings);
    }

    private async saveCompletedLogo(bracketId: number): Promise<void> {
        this.saving = true;
        try {
            await this.bracketsApi.saveLogo(bracketId, this.logoUrl.trim() || null, this.logoAttribution);
            await this.router.navigate(['/manage/brackets'], { state: { message: 'Bracket logo saved.' } });
        } catch (error) {
            this.error = this.message(error);
        } finally {
            this.saving = false;
            this.changeDetector.markForCheck();
        }
    }

    @ViewChild('logoSearchDialog') private logoSearchDialog?: ElementRef<HTMLDialogElement>;
    private logoSearchRequest?: AbortController;
    logoQuery = '';
    logoResults: CommonsLogo[] = [];
    logoSearchLoading = false;
    logoSearchComplete = false;
    logoSearchError = '';

    openLogoSearch(): void {
        this.logoQuery = this.artist.trim();
        this.logoResults = [];
        this.logoSearchComplete = false;
        this.logoSearchError = '';
        this.logoSearchDialog?.nativeElement.showModal();
        if (this.logoQuery.length >= 2) void this.searchLogos();
    }

    async searchLogos(): Promise<void> {
        const query = this.logoQuery.trim();
        this.logoSearchRequest?.abort();
        const request = this.logoSearchRequest = new AbortController();
        this.logoResults = [];
        this.logoSearchError = '';
        this.logoSearchComplete = false;
        this.logoSearchLoading = true;
        try {
            const { results } = await this.bracketsApi.searchLogos(this.editingId, query, request.signal);
            if (request.signal.aborted) return;
            this.logoResults = results;
            this.logoSearchComplete = true;
        } catch (error) {
            if (!request.signal.aborted) this.logoSearchError = apiErrorMessage(error, 'Could not find logos.');
        } finally {
            if (!request.signal.aborted) {
                this.logoSearchLoading = false;
                this.changeDetector.markForCheck();
            }
        }
    }

    cancelLogoSearch(): void {
        this.logoSearchRequest?.abort();
        this.logoSearchLoading = false;
    }

    selectLogo(logo: CommonsLogo): void {
        this.logoUrl = logo.thumbnailUrl;
        this.logoAttribution = logo.sourceUrl ? {
            imageUrl: logo.thumbnailUrl,
            title: logo.title,
            sourceUrl: logo.sourceUrl,
            creator: logo.creator,
            credit: logo.credit,
            licenseName: logo.licenseName,
            licenseUrl: logo.licenseUrl
        } : null;
        this.logoSearchDialog?.nativeElement.close();
    }

    readonly failedBracketLogos = new Set<string>();
    title = '';
    artist = '';
    songCount = 16;
    songList = '';
    @ViewChild('seedHelpDialog')
    seedHelpDialog?: ElementRef<HTMLDialogElement>;
    openSeedHelp(): void { this.seedHelpDialog?.nativeElement.showModal(); }
    closeSeedHelp(): void { this.seedHelpDialog?.nativeElement.close(); }
    @ViewChild('seedingDialog')
    seedingDialog?: ElementRef<HTMLDialogElement>;
    seedingDraft: (number | null)[] = [];
    seedingSelected = new Set<number>();
    seedingSearch = '';
    seedingTarget: number | null = 1;
    openSeeding(): void {
        this.modalErrors['seeding'] = '';
        this.seedingDraft = this.songs.map(song => song.assignedSeed ?? null);
        this.seedingSelected = new Set();
        this.seedingSearch = '';
        this.seedingTarget = 1;
        this.seedingDialog?.nativeElement.showModal();
    }
    closeSeeding(): void {
        if (this.modalSaving)
            return;
        this.seedingDialog?.nativeElement.close();
    }
    get seedingGroups(): (number | null)[] { return [null, ...this.seedRanks]; }
    seedingGroupSongs(rank: number | null): {
        index: number;
        song: BracketSong;
    }[] { return seedGroupSongs(this.songs, this.seedingDraft, rank, this.seedingSearch); }
    trackSeedingSong(_index: number, entry: {
        index: number;
    }): number { return entry.index; }
    seedingGroupCount(rank: number | null): number { return this.seedingDraft.filter(seed => seed === rank).length; }
    toggleSeedingSong(index: number, checked: boolean): void {
        if (checked)
            this.seedingSelected.add(index);
        else
            this.seedingSelected.delete(index);
    }
    selectVisibleSeeding(): void {
        for (const rank of this.seedingGroups)
            for (const { index } of this.seedingGroupSongs(rank))
                this.seedingSelected.add(index);
    }
    get seedingTargetRemaining(): number {
        return this.seedingTarget === null ? this.songs.length : Math.max(0, this.songCount / this.seedingSize - this.seedingGroupCount(this.seedingTarget));
    }
    get seedingAssignmentOverflow(): boolean {
        if (this.seedingTarget === null)
            return false;
        const incoming = [...this.seedingSelected].filter(index => this.seedingDraft[index] !== this.seedingTarget).length;
        return incoming > this.seedingTargetRemaining;
    }
    get seedingOverCapacity(): boolean {
        return this.seedRanks.some(rank => this.seedingGroupCount(rank) > this.songCount / this.seedingSize);
    }
    applyBulkSeed(): void {
        if (!this.seedingSelected.size || this.seedingAssignmentOverflow)
            return;
        this.seedingDraft = this.seedingDraft.map((rank, index) => this.seedingSelected.has(index) ? this.seedingTarget : rank);
        this.seedingSelected.clear();
    }
    get seedingIncomplete(): boolean {
        return this.seedingDraft.some(seed => seed == null) || this.seedRanks.some(rank => this.seedingGroupCount(rank) !== this.songCount / this.seedingSize);
    }
    async saveSeeding(): Promise<void> {
        if (this.seedingOverCapacity)
            return;
        const songs = this.songs.map((song, index) => ({ ...song, assignedSeed: this.seedingDraft[index] ?? null }));
        await this.saveModalSettings('seeding', 'Seeding', { seedingSize: this.seedingSize, songs }, this.seedingDialog?.nativeElement, () => { this.songs = this.songs.map(song => ({ ...song, assignedSeed: songs.find(item => item.title === song.title)?.assignedSeed ?? null })); this.useSeeds = true; this.refreshFieldErrors(); });
    }
    useSeeds = false;
    seedingSize = 4;
    get seedingSizeOptions(): number[] { return [4, 8, 16, 32, 64, 128].filter(size => size <= this.songCount); }
    get seedRanks(): number[] { return Array.from({ length: this.seedingSize }, (_, i) => i + 1); }
    seedAssignmentCount(rank: number): number { return this.songs.filter(song => song.assignedSeed === rank).length; }
    toggleUseSeeds(checked: boolean): void {
        this.useSeeds = checked;
        if (!checked && ['seed', 'seed_low'].includes(this.tiebreakerOption))
            this.tiebreakerOption = 'admin_pick';
        if (this.seedingSize > this.songCount)
            this.seedingSize = this.songCount;
    }
    changeSeedRange(): void { this.songs = this.songs.map(song => ({ ...song, assignedSeed: song.assignedSeed != null && song.assignedSeed <= this.seedingSize ? song.assignedSeed : null })); }
    songCountChanged(): void {
        if (this.seedingSize > this.songCount) {
            this.seedingSize = this.songCount;
            this.changeSeedRange();
        }
        this.refreshFieldErrors();
        this.updateSessionPreview();
    }
    private seedAssignmentError(): string { return seedAssignmentError(this.songs, this.useSeeds, this.songCount, this.seedingSize); }
    songs: BracketSong[] = [];
    isMedley = false;
    medleyTracks: MedleyTrack[] = [];
    medleySearchIndex = -1;
    medleySearchMessage = '';
    medleySpotifyResults: SpotifyTrack[] = [];
    medleyYouTubeResults: YouTubeVideo[] = [];
    private medleyRequest?: AbortController;
    medleyAlbumName = '';
    medleyAlbumTracks: Array<{ track: SpotifyAlbumTrack; selected: boolean }> = [];
    get hasSelectedMedleyAlbumTracks(): boolean { return this.medleyAlbumTracks.some(row => row.selected); }

    private emptyMedleyTrack(): MedleyTrack { return {title:'',artist:'',spotifyUrl:'',youtubeUrl:''}; }

    addMedleyTrack(): void {
        if (this.medleyTracks.length < 32) this.medleyTracks.push(this.emptyMedleyTrack());
    }

    removeMedleyTrack(index: number): void {
        if (this.medleyTracks.length <= 2) return;
        this.clearMedleySearch();
        this.medleyTracks.splice(index, 1);
    }

    moveMedleyTrack(index: number, direction: -1 | 1): void {
        const target = index + direction;
        if (target < 0 || target >= this.medleyTracks.length) return;
        this.clearMedleySearch();
        [this.medleyTracks[index], this.medleyTracks[target]] = [this.medleyTracks[target], this.medleyTracks[index]];
    }

    toggleMedley(enabled: boolean): void {
        this.isMedley = enabled;
        this.clearMedleySearch();
        if (enabled && !this.medleyTracks.length) this.medleyTracks = [this.emptyMedleyTrack(), this.emptyMedleyTrack()];
    }

    clearMedleySearch(): void {
        this.medleyRequest?.abort();
        this.medleySearchIndex = -1;
        this.medleySearchMessage = '';
        this.medleySpotifyResults = [];
        this.medleyYouTubeResults = [];
        this.medleyAlbumName = '';
        this.medleyAlbumTracks = [];
    }

    async searchMedleyTrack(index: number, provider: 'spotify' | 'youtube'): Promise<void> {
        const track = this.medleyTracks[index];
        const title = track.title.trim();
        if (!title) return;
        this.clearMedleySearch();
        const artist = (track.artist || this.songDraft.artist || this.artist).trim();
        const request = this.medleyRequest = new AbortController();
        this.medleySearchIndex = index;
        this.medleySearchMessage = 'Searching…';
        try {
            if (provider === 'spotify') {
                const result = await this.bracketsApi.searchSpotify(this.editingId, [title, artist].filter(Boolean).join(' ').slice(0, 200), request.signal);
                if (request.signal.aborted) return;
                this.medleySpotifyResults = result.tracks;
            } else {
                const result = await this.bracketsApi.searchYouTube(this.editingId, title, artist, request.signal);
                if (request.signal.aborted) return;
                this.medleyYouTubeResults = result.videos;
            }
            this.medleySearchMessage = this.medleySpotifyResults.length || this.medleyYouTubeResults.length ? '' : 'No matches found.';
        } catch (error) {
            if (!request.signal.aborted) this.medleySearchMessage = this.message(error);
        } finally {
            if (!request.signal.aborted) this.changeDetector.markForCheck();
        }
    }

    async browseMedleyAlbum(index: number, result: SpotifyTrack): Promise<void> {
        if (!result.spotifyAlbumId) return;
        this.clearMedleySearch();
        const request = this.medleyRequest = new AbortController();
        this.medleySearchIndex = index;
        this.medleyAlbumName = result.album;
        this.medleySearchMessage = 'Loading album tracks…';
        try {
            const { tracks } = await this.bracketsApi.getSpotifyAlbumTracks(this.editingId, result.spotifyAlbumId, request.signal);
            if (request.signal.aborted) return;
            this.medleyAlbumTracks = tracks.map(track => ({track,selected:track.spotifyTrackId === result.spotifyTrackId}));
            this.medleySearchMessage = tracks.length ? '' : 'No album tracks found.';
        } catch (error) {
            if (!request.signal.aborted) this.medleySearchMessage = this.message(error);
        } finally {
            if (!request.signal.aborted) this.changeDetector.markForCheck();
        }
    }

    addMedleyAlbumTracks(index: number): void {
        const selected = this.medleyAlbumTracks.filter(row => row.selected).map(row => row.track);
        if (!selected.length) return;
        const original = this.medleyTracks[index];
        let replaced = 1;
        while (replaced < selected.length && index + replaced < this.medleyTracks.length) {
            const next = this.medleyTracks[index + replaced];
            if (next.title.trim() || next.artist.trim() || next.spotifyUrl.trim() || next.youtubeUrl.trim()) break;
            replaced++;
        }
        if (this.medleyTracks.length - replaced + selected.length > 32) {
            this.medleySearchMessage = 'Select fewer tracks. A medley can have up to 32 tracks.';
            return;
        }
        const tracks = selected.map(track => ({
            title: track.title,
            artist: track.artist.slice(0, 160),
            spotifyUrl: track.spotifyUrl ?? '',
            youtubeUrl: original.title.trim().toLowerCase() === track.title.toLowerCase() ? original.youtubeUrl : ''
        }));
        this.medleyTracks.splice(index, replaced, ...tracks);
        this.clearMedleySearch();
    }

    selectMedleySpotify(track: MedleyTrack, result: SpotifyTrack): void {
        track.title = result.title;
        track.artist = result.artist.slice(0, 160);
        track.spotifyUrl = result.spotifyUrl ?? '';
        this.clearMedleySearch();
    }

    songDraft: BracketSong = this.emptySong();
    songError = '';
    songSaving = false;
    removalIndex: number | null = null;
    removalError = '';
    @ViewChild('removeSongDialog')
    removeSongDialog?: ElementRef<HTMLDialogElement>;
    editingSongIndex: number | null = null;
    @ViewChild('songsManagerDialog')
    songsManagerDialog?: ElementRef<HTMLDialogElement>;
    songSlots: SongSlot[] = [];
    activeSongSlot: number | null = null;
    slotTracks: SpotifyTrack[] = [];
    slotSearchLoading = false;
    slotSearchMessage = '';
    private slotRequest?: AbortController;
    private slotTimer?: ReturnType<typeof setTimeout>;

    get stagedSlotCount(): number { return this.songSlots.filter(slot => slot.song).length; }

    get slotYouTubeLoading(): boolean { return this.songSlots.some(slot => !!slot.youtubeRequest); }

    private stopSlotYouTubeSearches(): void {
        for (const slot of this.songSlots) slot.youtubeRequest?.abort();
    }

    private stopSlotSearch(): void {
        clearTimeout(this.slotTimer);
        this.slotRequest?.abort();
        this.slotSearchLoading = false;
        this.slotTracks = [];
        this.slotSearchMessage = '';
    }

    searchSongSlot(index: number, query: string): void {
        const slot = this.songSlots[index];
        slot.youtubeRequest?.abort();
        slot.youtubeRequest = undefined;
        slot.youtubeVideos = undefined;
        slot.youtubeMessage = '';
        slot.query = query;
        slot.song = null;
        this.stopSlotSearch();
        this.activeSongSlot = index;
        if (query.trim().length >= 2) this.slotTimer = setTimeout(() => void this.loadSlotTracks(query.trim()), 400);
    }

    private async loadSlotTracks(query: string): Promise<void> {
        const request = this.slotRequest = new AbortController();
        this.slotSearchLoading = true;
        this.changeDetector.markForCheck();
        try {
            const { tracks } = await this.bracketsApi.searchSpotify(this.editingId, query, request.signal);
            if (request.signal.aborted) return;
            this.slotTracks = tracks;
            if (!tracks.length) this.slotSearchMessage = 'No matching tracks found.';
        } catch (error) {
            if (!request.signal.aborted) this.slotSearchMessage = this.message(error);
        } finally {
            if (!request.signal.aborted) {
                this.slotSearchLoading = false;
                this.changeDetector.markForCheck();
            }
        }
    }

    selectSlotTrack(index: number, track: SpotifyTrack): void {
        const title = track.title.trim();
        if (!title || title.length > 200) {
            this.slotSearchMessage = 'This title exceeds the 200-character song limit. Enter it manually to shorten it.';
            return;
        }
        const key = title.toLowerCase();
        if (this.songs.some(song => song.title.trim().toLowerCase() === key) ||
            this.songSlots.some((slot, position) => position !== index && slot.song?.title.toLowerCase() === key)) {
            this.slotSearchMessage = 'This song is already in the bracket.';
            return;
        }
        this.songSlots[index] = {
            query: title,
            song: { ...this.emptySong(), title, artist: track.artist.slice(0, 160), album: track.album.slice(0, 200),
                year: track.year, albumCoverUrl: track.albumCoverUrl ?? '', spotifyUrl: track.spotifyUrl ?? '' }
        };
        this.stopSlotSearch();
        this.activeSongSlot = null;
        void this.lookupSlotYouTube(this.songSlots[index]);
    }

    async lookupSlotYouTube(slot: SongSlot): Promise<void> {
        const song = slot.song;
        const artist = song?.artist?.trim();
        if (!song || !artist || slot.youtubeRequest) return;
        const request = slot.youtubeRequest = new AbortController();
        slot.youtubeVideos = [];
        slot.youtubeMessage = 'Looking up a YouTube video…';
        try {
            const { videos, suggestedUrl } = await this.bracketsApi.searchYouTube(this.editingId, song.title, artist, request.signal);
            if (request.signal.aborted) return;
            slot.youtubeVideos = videos;
            if (!song.youtubeUrl && suggestedUrl) song.youtubeUrl = suggestedUrl;
            slot.youtubeMessage = videos.length ? '' : 'No YouTube matches found.';
        } catch (error) {
            if (!request.signal.aborted) slot.youtubeMessage = this.message(error);
        } finally {
            if (!request.signal.aborted) {
                slot.youtubeRequest = undefined;
                this.changeDetector.markForCheck();
            }
        }
    }

    private prepareSongSlots(): void {
        this.stopSlotYouTubeSearches();
        this.stopSlotSearch();
        this.activeSongSlot = null;
        this.songSlots = Array.from({ length: Math.max(0, this.songCount - this.songs.length) }, () => ({ query: '', song: null }));
    }

    private async saveSongSlots(resetHistory = false): Promise<void> {
        if (this.songSaving || this.modalSaving || this.slotYouTubeLoading) return;
        this.songSaving = true;
        this.modalErrors['songs'] = '';
        try {
            const additions = this.songSlots.flatMap(slot => slot.song ? [slot.song] : []);
            await this.persistSongs([...this.songs, ...additions], resetHistory);
            this.prepareSongSlots();
            this.songsManagerDialog?.nativeElement.close();
        } catch (error) {
            if (this.offerHistoryReset(error, 'modal')) this.modalRetry = () => this.saveSongSlots(true);
            else this.modalErrors['songs'] = this.message(error);
        } finally {
            this.songSaving = false;
            this.changeDetector.markForCheck();
        }
    }
    private songSettingsSnapshot: {
        songCount: number;
        useSeeds: boolean;
        seedingSize: number;
        seeds: Map<number, number | null>;
    } | null = null;
    openSongsManager(): void {
        this.songSettingsSnapshot = { songCount: this.songCount, useSeeds: this.useSeeds, seedingSize: this.seedingSize, seeds: new Map(this.songs.filter(song => song.bracketSongId != null).map(song => [song.bracketSongId!, song.assignedSeed ?? null])) };
        this.modalErrors['songs'] = '';
        this.prepareSongSlots();
        this.songsManagerDialog?.nativeElement.showModal();
    }
    closeSongsManager(): void {
        if (this.songSaving || this.modalSaving)
            return;
        const saved = this.songSettingsSnapshot;
        if (saved) {
            this.songCount = saved.songCount;
            this.useSeeds = saved.useSeeds;
            this.seedingSize = saved.seedingSize;
            this.songs = this.songs.map(song => song.bracketSongId != null && saved.seeds.has(song.bracketSongId) ? { ...song, assignedSeed: saved.seeds.get(song.bracketSongId)! } : song);
            this.updateSessionPreview();
        }
        this.stopSlotYouTubeSearches();
        this.stopSlotSearch();
        this.songsManagerDialog?.nativeElement.close();
    }
    @ViewChild('songOrderDialog')
    songOrderDialog?: ElementRef<HTMLDialogElement>;
    songOrderDraft: BracketSong[] = [];
    songOrderPositions: number[] = [];
    songOrderError = '';
    songOrderSaving = false;
    openSongOrder(): void { this.songOrderDraft = [...this.songs]; this.songOrderPositions = this.songs.map((_, index) => index); this.songOrderError = ''; this.songOrderDialog?.nativeElement.showModal(); }
    closeSongOrder(): void {
        if (!this.songOrderSaving)
            this.songOrderDialog?.nativeElement.close();
    }
    canMoveSong(index: number, target: number): boolean { return canReorderSong(this.songOrderDraft, index, target, this.songOrderSaving); }
    moveSong(index: number, target: number): void {
        if (this.canMoveSong(index, target))
            this.songOrderDraft = reorderSong(this.songOrderDraft, index, target);
    }
    async saveSongOrder(resetHistory = false): Promise<void> {
        if (this.songOrderSaving)
            return;
        if (this.songOrderDraft.every((song, index) => song === this.songs[index])) {
            this.closeSongOrder();
            return;
        }
        this.songOrderSaving = true;
        this.songOrderError = '';
        let saved = false;
        try {
            await this.persistSongs(this.songOrderDraft, resetHistory);
            saved = true;
        }
        catch (error) {
            if (!this.offerHistoryReset(error, 'order'))
                this.songOrderError = this.message(error);
        }
        finally {
            this.songOrderSaving = false;
            // Flush the returned order and enabled controls before restoring focus to
            // the parent dialog. Native dialog close does not drive Angular rendering.
            this.changeDetector.detectChanges();
        }
        if (saved)
            this.songOrderDialog?.nativeElement.close();
    }
    @ViewChild('songDialog')
    songDialog?: ElementRef<HTMLDialogElement>;
    openSongModal(index: number | null = null): void {
        this.updateSpotifyQuery('');
        this.resetYouTubeLookup();
        this.editingSongIndex = index;
        this.songDraft = index === null ? { ...this.emptySong(), artist: this.artist } : { ...this.songs[index] };
        this.clearMedleySearch();
        this.medleyTracks = (this.songDraft.medleyTracks ?? []).map(track =>
            typeof track === 'string' ? {title:track,artist:'',spotifyUrl:'',youtubeUrl:''} : {...track});
        this.isMedley = !!this.medleyTracks.length;
        this.songError = '';
        this.songDialog?.nativeElement.showModal();
    }
    closeSongModal(): void {
        if (!this.songSaving)
            this.songDialog?.nativeElement.close();
    }
    onSongModalClosed(): void {
        this.clearMedleySearch();
        this.updateSpotifyQuery('');
        this.resetYouTubeLookup();
        this.songDraft = this.emptySong();
        this.editingSongIndex = null;
        this.songError = '';
    }
    @ViewChild('spotifySongSearch') private spotifySongSearch?: ElementRef<HTMLInputElement>;
    spotifyQuery = '';
    spotifyTracks: SpotifyTrack[] = [];
    spotifySearching = false;
    spotifySearchError = '';
    spotifyNoResults = false;
    private spotifySearchController?: AbortController;
    private spotifySearchTimer?: ReturnType<typeof setTimeout>;

    updateSpotifyQuery(query: string): void {
        clearTimeout(this.spotifySearchTimer);
        this.spotifySearchController?.abort();
        this.spotifyQuery = query;
        this.spotifyTracks = [];
        this.spotifySearching = false;
        this.spotifySearchError = '';
        this.spotifyNoResults = false;
        if (query.trim().length >= 2) {
            this.spotifySearchTimer = setTimeout(() => void this.searchSpotify(), 400);
        }
    }

    async searchSpotify(): Promise<void> {
        const query = this.spotifyQuery.trim();
        if (query.length < 2 || this.spotifySearching || this.songSaving) return;
        clearTimeout(this.spotifySearchTimer);
        this.spotifySearchError = '';
        this.spotifyNoResults = false;
        const controller = new AbortController();
        this.spotifySearchController = controller;
        this.spotifySearching = true;
        this.changeDetector.markForCheck();
        try {
            const { tracks } = await this.bracketsApi.searchSpotify(this.editingId, query, controller.signal);
            if (controller.signal.aborted) return;
            this.spotifyTracks = tracks;
            this.spotifyNoResults = tracks.length === 0;
        } catch (error) {
            if (!controller.signal.aborted) this.spotifySearchError = this.message(error);
        } finally {
            if (!controller.signal.aborted) {
                this.spotifySearchController = undefined;
                this.spotifySearching = false;
                this.changeDetector.markForCheck();
            }
        }
    }

    selectSpotifyTrack(track: SpotifyTrack): void {
        const youtubeUrl = this.songDraft.youtubeUrl === this.autofilledYouTubeUrl ? '' : this.songDraft.youtubeUrl;
        this.resetYouTubeLookup();
        this.songDraft = {
            ...this.songDraft,
            title: track.title,
            artist: track.artist.slice(0, 160),
            album: track.album,
            year: track.year,
            albumCoverUrl: track.albumCoverUrl ?? '',
            spotifyUrl: track.spotifyUrl ?? '',
            youtubeUrl
        };
        this.updateSpotifyQuery('');
        if (!youtubeUrl?.trim()) void this.lookupYouTube(this.songDraft.title, this.songDraft.artist ?? '');
    }

    youtubeVideos: YouTubeVideo[] = [];
    youtubeLookupMessage = '';
    private youtubeLookupController?: AbortController;
    private autofilledYouTubeUrl?: string;

    private resetYouTubeLookup(): void {
        this.youtubeLookupController?.abort();
        this.youtubeLookupController = undefined;
        this.autofilledYouTubeUrl = undefined;
        this.youtubeVideos = [];
        this.youtubeLookupMessage = '';
    }

    updateYouTubeUrl(url: string): void {
        this.resetYouTubeLookup();
        this.songDraft.youtubeUrl = url;
    }

    private async lookupYouTube(title: string, artist: string): Promise<void> {
        if (!title || !artist) return;
        const controller = new AbortController();
        this.youtubeLookupController = controller;
        this.youtubeLookupMessage = 'Looking up a YouTube video…';
        try {
            const { videos, suggestedUrl } = await this.bracketsApi.searchYouTube(this.editingId, title, artist, controller.signal);
            if (controller.signal.aborted) return;
            if (this.songDraft.title !== title || this.songDraft.artist !== artist || this.songSaving) {
                this.youtubeLookupMessage = '';
                return;
            }
            if (suggestedUrl) {
                this.songDraft.youtubeUrl = suggestedUrl;
                this.autofilledYouTubeUrl = suggestedUrl;
                this.youtubeLookupMessage = 'YouTube URL filled in. You can edit it before saving.';
            } else {
                this.youtubeVideos = videos;
                this.youtubeLookupMessage = videos.length ? 'Choose a YouTube video or enter a URL.' : 'No YouTube matches found. You can enter a URL manually.';
            }
        } catch (error) {
            if (!controller.signal.aborted) this.youtubeLookupMessage = this.message(error);
        } finally {
            if (!controller.signal.aborted) {
                this.youtubeLookupController = undefined;
                this.changeDetector.markForCheck();
            }
        }
    }

    private emptySong(): BracketSong { return { assignedSeed: null, albumId: null, albumCoverUrl: '', seed: null, title: '', category: '', album: '', year: null, youtubeUrl: '', spotifyUrl: '' }; }
    seedKeydown(event: KeyboardEvent): void {
        if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1 && !/^[0-9]$/.test(event.key))
            event.preventDefault();
    }
    seedBeforeInput(event: Event): void {
        const data = (event as InputEvent).data;
        if (data && !/^[0-9]+$/.test(data))
            event.preventDefault();
    }
    seedPaste(event: ClipboardEvent): void {
        if (!/^[0-9]+$/.test(event.clipboardData?.getData('text') ?? ''))
            event.preventDefault();
    }
    async addSong(resetHistory = false, keepSearching = false): Promise<void> {
        if (this.songSaving)
            return;
        this.songError = '';
        const song = { ...this.songDraft, title: this.songDraft.title.trim() };
        if (this.isMedley && this.medleyTracks.some(track => !track.title.trim() || track.title.trim().length > 200)) {
            this.songError = 'Enter a title of up to 200 characters for each medley track.';
            return;
        }
        song.medleyTracks = this.isMedley ? this.medleyTracks.map(track => ({
            title: track.title.trim(), artist: track.artist.trim(), spotifyUrl: track.spotifyUrl.trim(), youtubeUrl: track.youtubeUrl.trim()
        })) : null;
        const previous = this.editingSongIndex === null ? undefined : this.songs[this.editingSongIndex];
        if (previous && (song.album !== previous.album || song.year !== previous.year || song.albumCoverUrl !== previous.albumCoverUrl)) {
            song.albumId = null;
        }
        if (song.seed != null && (!Number.isInteger(song.seed) || song.seed < 1 || song.seed > 16)) {
            this.songError = 'Seed must be a whole number from 1 to 16, or left blank.';
            return;
        }
        if (!song.title) {
            this.songError = 'Song title is required.';
            return;
        }
        if (this.editingSongIndex === null && this.songs.length >= this.songCount) {
            this.songError = `This bracket already has ${this.songCount} songs.`;
            return;
        }
        if (this.songs.some((item, index) => index !== this.editingSongIndex && item.title.toLocaleLowerCase() === song.title.toLocaleLowerCase())) {
            this.songError = 'This song is already in the bracket.';
            return;
        }
        const songs = this.editingSongIndex === null
            ? [...this.songs, song]
            : this.songs.map((item, index) => index === this.editingSongIndex ? song : item);
        this.songSaving = true;
        try {
            await this.persistSongs(songs, resetHistory, this.editingSongIndex !== null);
            if (keepSearching && this.songs.length < this.songCount) {
                this.updateSpotifyQuery('');
                this.resetYouTubeLookup();
                this.songDraft = { ...this.emptySong(), artist: this.artist };
                this.clearMedleySearch();
                this.isMedley = false;
                this.medleyTracks = [];
                this.spotifySongSearch?.nativeElement.focus();
            } else {
                this.songDialog?.nativeElement.close();
            }
        }
        catch (error) {
            if (!this.offerHistoryReset(error, 'song'))
                this.songError = this.message(error);
        }
        finally {
            this.songSaving = false;
            this.changeDetector.markForCheck();
        }
    }
    removeSong(index: number): void {
        this.removalIndex = index;
        this.removalError = '';
        this.removeSongDialog?.nativeElement.showModal();
    }
    closeRemovalModal(): void {
        if (!this.songSaving)
            this.removeSongDialog?.nativeElement.close();
    }
    async confirmRemoveSong(resetHistory = false): Promise<void> {
        if (this.songSaving || this.removalIndex === null)
            return;
        this.songSaving = true;
        this.removalError = '';
        try {
            await this.persistSongs(this.songs.filter((_, i) => i !== this.removalIndex), resetHistory);
            this.removeSongDialog?.nativeElement.close();
            this.removalIndex = null;
        }
        catch (error) {
            if (!this.offerHistoryReset(error, 'remove'))
                this.removalError = this.message(error);
        }
        finally {
            this.songSaving = false;
            this.changeDetector.markForCheck();
        }
    }
    private async persistSongs(songs: BracketSong[], resetHistory = false, metadataOnly = false): Promise<void> {
        const result = await this.bracketsApi.saveSongs(this.editingId, songs, this.title, this.artist, resetHistory, metadataOnly);
        this.editingId = result.bracketId;
        this.songs = result.songs.map(song => { const draft = songs.find(draft => draft.title === song.title); return { ...song, reorderLocked: draft?.reorderLocked ?? song.reorderLocked, assignedSeed: draft ? draft.assignedSeed ?? null : song.assignedSeed ?? null }; });
        if (resetHistory)
            this.startAt = '';
        this.syncSongs();
        if (this.songsManagerDialog?.nativeElement.open) this.prepareSongSlots();
        this.showSessionToast('Songs Saved', 'success');
        this.success = result.needsSetup
            ? 'Songs saved. Voting is paused until the field is complete and the bracket schedule is configured.'
            : 'Songs saved.';
    }
    private syncSongs(): void { this.songList = this.songs.map(song => song.title).join('\n'); this.refreshFieldErrors(); }
    isSuper = false;
    participantRoles: Record<number,'member'|'commissioner'> = {};
    invitations: InvitationParticipant[] = [];
    get pendingInvitationCount(): number {
        const byUser = new Map(this.invitations.map(invitation => [invitation.userId, invitation]));
        return this.participantIds.filter(id => {
            const invitation = byUser.get(id);
            return !invitation || (invitation.status === 'pending' && !invitation.sentAt);
        }).length;
    }
    invitationNotice = '';
    invitationSending = false;
    async loadInvitations(): Promise<void> {
        this.invitations = [];
        if (!this.editingId) return;
        try { this.invitations = (await this.bracketsApi.getInvitations(this.editingId)).participants; }
        catch { this.invitationNotice = 'Could not load invitation statuses. Reopen this form to try again.'; }
        this.changeDetector.markForCheck();
    }
    async retryInvitations(): Promise<void> {
        if (!this.editingId || this.invitationSending) return;
        this.invitationSending = true; this.invitationNotice = '';
        try {
            const result = await this.bracketsApi.sendInvitations(this.editingId);
            this.invitations = result.participants;
            this.invitationNotice = `${result.delivery.sent} invitation emails sent. ${result.delivery.failed} failed. Pending failed emails can be retried after one minute.`;
        } catch(error) { this.invitationNotice = this.message(error); }
        finally { this.invitationSending = false; this.changeDetector.markForCheck(); }
    }
    readonly participantEditor = new ParticipantEditor();
    participantIds: number[] = [];
    @ViewChild('participantsDialog')
    participantsDialog?: ElementRef<HTMLDialogElement>;
    newParticipant: {displayName: string; email: string} | null = null;
    openParticipantsModal(): void {
        this.newParticipant = null;
        this.participantEditor.open(this.participantIds, this.members, this.participantRoles, this.invitations);
        this.participantsDialog?.nativeElement.showModal();
    }
    closeParticipantsModal(): void {
        if (!this.participantEditor.saving)
            this.participantsDialog?.nativeElement.close();
    }
    get selectedParticipants(): BracketParticipant[] {
        return this.members.filter(member => this.participantEditor.ids.includes(member.userId));
    }
    get availableParticipants(): BracketParticipant[] {
        return this.members.filter(member => !this.participantEditor.ids.includes(member.userId));
    }
    get allParticipantsSelected(): boolean { return this.participantEditor.allSelected(this.members); }
    selectAllParticipants(): void { this.participantEditor.selectAll(this.members); }
    async saveParticipants(): Promise<void> {
        if (this.participantEditor.saving)
            return;
        if (!this.participantEditor.ids.some(id=>this.participantEditor.roles[id]==='commissioner')) {
            this.participantEditor.error = 'Keep at least one selected participant with the Commissioner role. Assign another commissioner before removing or changing the last one.';
            return;
        }
        const changes = this.participantEditor.changes(this.members, this.editingId !== null);
        if (changes === null)
            return;
        this.participantEditor.saving = true;
        this.participantEditor.error = '';
        try {
            const result = await this.bracketsApi.saveParticipants(this.editingId, { newParticipant: this.newParticipant ?? undefined, invitationChanges: this.isSuper ? this.participantEditor.invitationChanges : undefined, participantIds: this.participantEditor.ids, participantRoles: Object.fromEntries(this.participantEditor.ids.map(id => [id,this.participantEditor.roles[id] ?? 'member'])), changes, title: this.title, artist: this.artist });
            this.editingId = result.bracketId;
            this.members = this.members.map(member => ({ ...member, email: result.members.find(item => item.userId === member.userId)?.email ?? member.email }));
            if (result.addedParticipant) this.members = [...this.members, result.addedParticipant].sort((a,b) => a.displayName.localeCompare(b.displayName));
            this.participantIds = [...result.participantIds];
            this.participantRoles = Object.fromEntries(this.participantIds.map(id => [id,this.participantEditor.roles[id] ?? 'member']));
            this.refreshFieldErrors();
            this.participantsDialog?.nativeElement.close();
            await this.loadInvitations();
            this.invitationNotice = result.invitations?.failed ? 'Participants saved, but some invitation emails failed. Retry below.' : 'Participants saved. New participants on published brackets have been invited.';
            if(result.statusEmails?.sent) this.invitationNotice += ` ${result.statusEmails.sent} status-update email(s) sent.`;
            if(result.statusEmails?.failed) this.invitationNotice += ` Status changes were saved, but ${result.statusEmails.failed} status-update email(s) could not be sent. Check email delivery logs; these notifications are not automatically retried.`;
            this.showSessionToast(result.statusEmails?.failed ? 'Participants saved; status email delivery failed' : 'Participants Saved', result.statusEmails?.failed ? 'error' : 'success');
        }
        catch (error) {
            this.participantEditor.error = error instanceof Error ? error.message : 'Could not save participants.';
        }
        finally {
            this.participantEditor.saving = false;
            this.changeDetector.markForCheck();
        }
    }
    startAt = '';
    finaleDate = '';
    finaleStartRound: number | null = null;
    get hasScheduledFinale(): boolean { return this.finaleStartRound !== null || !!this.finaleDate; }
    setScheduledFinale(enabled: boolean): void {
        if (enabled) this.finaleStartRound ??= Math.log2(this.songCount);
        else { this.finaleDate = ''; this.finaleStartRound = null; }
        this.updateSessionPreview();
    }
    private finaleOptionsSongCount: number | null = null;
    private cachedFinaleRoundOptions: Array<{
        roundNumber: number;
        name: string;
    }> = [];
    get finaleRoundOptions(): Array<{
        roundNumber: number;
        name: string;
    }> {
        if (this.finaleOptionsSongCount !== this.songCount) {
            this.finaleOptionsSongCount = this.songCount;
            this.cachedFinaleRoundOptions = Array.from({ length: Math.log2(this.songCount) }, (_, index) => { const size = this.songCount / (2 ** index); return { roundNumber: index + 1, name: size === 2 ? 'Championship' : size === 4 ? 'Final Four' : size === 8 ? 'Elite 8' : size === 16 ? 'Sweet 16' : `Round of ${size}` }; });
        }
        return this.cachedFinaleRoundOptions;
    }
    trackFinaleRound(_index: number, round: {
        roundNumber: number;
    }): number { return round.roundNumber; }
    songsPerSession = 2;
    noSessionTimer = false;
    randomizationMode: RandomizationMode = 'none';
    randomizationDraft: RandomizationMode = 'none';
    get randomizeSongs(): boolean { return this.randomizationMode !== 'none'; }
    readonly drawLabels: Record<RandomizationMode, string> = {
        none: 'Manual order',
        round1: 'Randomize first round',
        each_round: 'Randomize each round'
    };
    @ViewChild('randomizationDialog')
    randomizationDialog?: ElementRef<HTMLDialogElement>;
    openRandomizationOptions(): void {
        this.modalErrors['randomization'] = '';
        this.randomizationDraft = this.randomizationMode;
        this.randomizationDialog?.nativeElement.showModal();
    }
    async saveRandomizationOptions(): Promise<void> {
        const mode = this.randomizationDraft;
        if (mode === this.randomizationMode) {
            this.cancelRandomizationOptions();
            return;
        }
        await this.saveModalSettings('randomization', 'Matchup draw', { randomizationMode: mode }, this.randomizationDialog?.nativeElement, () => { this.randomizationMode = mode; });
    }
    cancelRandomizationOptions(): void {
        if (this.modalSaving)
            return;
        this.randomizationDialog?.nativeElement.close();
    }
    automaticEmailsDisabled = false;
    sendVotingReminders = false;
    votingReminderHours: number | null = null;
    private get votingReminderHoursToSave(): number | null {
        return this.sendVotingReminders ? this.votingReminderHours : null;
    }
    get votingReminderMaxHours(): number {
        const minutes = this.currentSessionSettings().minutes;
        return minutes != null && Number.isFinite(minutes) && minutes > 0
            ? Math.min(65535, Math.floor(minutes / 60)) : 65535;
    }
    get votingReminderError(): string {
        if (!this.sendVotingReminders) return '';
        const maximum = this.votingReminderMaxHours;
        if (maximum === 0) return 'Turn off voting reminders for sessions shorter than an hour.';
        const hours = this.votingReminderHours;
        if (hours === null) return 'Enter how many hours before voting closes to send the reminder.';
        if (Number.isInteger(hours) && hours >= 1 && hours <= maximum) return '';
        return `Enter a whole number from 1 to ${maximum} hours.`;
    }
    anonymous = false;
    tiebreakerOption: TiebreakerOption = 'admin_pick';
    readonly tiebreakerLabels: Record<TiebreakerOption, string> = { random: 'Random', speed: 'Speed', seed: 'Seed (higher seed wins, #1 beats #2)', seed_low: 'Seed (lower seed wins, #2 beats #1)', admin_pick: "Admin pick (the admin's choice advances)" };
    durationValue = 1;
    durationUnit: 'minutes' | 'hours' | 'days' | 'weeks' = 'weeks';
    readonly songCounts = [4, 8, 16, 32, 64, 128];
    ngOnInit(): void {
        this.success = window.history.state?.message ?? '';
        this.routeSubscription = this.route.paramMap.subscribe(() => { void this.loadRoute(); });
    }
    private async loadRoute(): Promise<void> {
        this.logoSearchDialog?.nativeElement.close();
        this.cancelLogoSearch();
        this.readController.abort();
        const controller = this.readController = new AbortController();
        await this.load(controller.signal);
        if (controller.signal.aborted) return;
        if (this.error)
            return;
        if (this.pageMode === 'add') {
            this.wizardStep = 0;
            this.resetForm();
            this.formOpen = true;
        }
        else if (this.pageMode === 'edit') {
            const id = Number(this.route.snapshot.paramMap.get('id'));
            if (Number.isSafeInteger(id) && id > 0) {
                this.loading = true;
                await this.loadBracket(id, controller.signal);
                if (controller.signal.aborted) return;
                this.loading = false;
            }
            else
                this.error = 'The requested bracket was not found.';
        }
        else
            this.formOpen = false;
        this.changeDetector.markForCheck();
    }
    async load(signal = this.readController.signal): Promise<void> {
        this.loading = true;
        this.error = '';
        try {
            const user = await this.authApi.getCurrentUser(signal);
            this.isSuper = user?.user_role === 'super';
            const bracketId = Number(this.route.snapshot.paramMap.get('id')) || undefined;
            const [brackets, members] = await Promise.all([this.bracketsApi.getAll(signal), this.isSuper || bracketId ? this.bracketsApi.getParticipants(signal, bracketId) : Promise.resolve([])]);
            if (signal.aborted) return;
            this.brackets = brackets;
            this.members = members;
        }
        catch (error) {
            if (!signal.aborted) this.error = this.message(error);
        }
        finally {
            if (!signal.aborted) {
                this.loading = false;
                this.changeDetector.markForCheck();
            }
        }
    }
    newBracket(): void { void this.router.navigate(['/manage/brackets/new']); }
    showList(): void {
        if (this.pageMode === 'list')
            void this.load();
        else
            void this.router.navigate(['/manage/brackets']);
    }
    edit(bracket: BracketRecord): Promise<boolean> { return this.router.navigate(['/manage/brackets', bracket.bracketId, 'edit']); }
    private async loadBracket(bracketId: number, signal = this.readController.signal): Promise<void> {
        this.error = '';
        this.success = '';
        try {
            const [item, sessionData] = await Promise.all([this.bracketsApi.get(bracketId, signal), this.bracketsApi.getSessions(bracketId, signal)]);
            if (signal.aborted) return;
            this.setSessionData(sessionData);
            this.sessionsError = '';
            this.sessionsNotice = '';
            this.randomizationMode = item.randomizationMode ?? 'none';
            this.automaticEmailsDisabled = !!item.automaticEmailsDisabled;
            this.votingReminderHours = item.votingReminderHours ?? null;
            this.sendVotingReminders = this.votingReminderHours !== null;
            this.anonymous = !!item.anonymous;
            this.sessionPlaylists = item.sessionPlaylists ?? [];
            this.tiebreakerOption = item.tiebreakerOption ?? 'admin_pick';
            this.editingStatus = item.status;
            this.editingId = item.bracketId;
            this.logoUrl = item.logoUrl ?? '';
            this.logoAttribution = item.logoAttribution ?? null;
            this.title = item.title;
            this.artist = item.artist;
            this.songCount = Number(item.songCount);
            this.useSeeds = item.seedingSize != null;
            this.seedingSize = item.seedingSize ?? 4;
            if (!this.useSeeds && ['seed', 'seed_low'].includes(this.tiebreakerOption))
                this.tiebreakerOption = 'admin_pick';
            this.songList = item.songList ?? '';
            this.songs = item.songs ?? this.songList.split(/\r?\n/).filter(Boolean).map(title => ({ ...this.emptySong(), title }));
            this.songDraft = this.emptySong();
            this.songError = '';
            this.participantIds = item.participantIds ?? [];
            this.participantRoles = item.participantRoles ?? {};
            await this.loadInvitations();
            this.startAt = item.startAt ? this.toLocalInput(item.startAt) : '';
            this.finaleDate = item.finaleAt ? item.finaleAt.slice(0, 10) : '';
            this.finaleStartRound = item.finaleStartRound == null ? null : Number(item.finaleStartRound);
            this.songsPerSession = Number(item.songsPerSession);
            this.noSessionTimer = item.sessionDurationMinutes === null;
            this.setDuration(this.noSessionTimer ? 10080 : Number(item.sessionDurationMinutes));
            if (item.durationUnit)
                this.durationUnit = item.durationUnit;
            if (item.durationValue != null)
                this.durationValue = item.durationValue;
            this.formOpen = true;
            this.scheduleBaseline = this.currentSessionSettings();
            this.lastPreviewTimingKey = sessionTimingKey(this.scheduleBaseline);
            if (this.sessionStoredDraft || !this.sessions.length) {
                this.lastPreviewTimingKey = '';
                this.updateSessionPreview();
            }
            if (item.sessionSchedule) {
                for (const session of this.sessions) {
                    const draft = item.sessionSchedule.find(row => row.weekNumber === session.weekNumber);
                    if (draft) {
                        session.startInput = sessionDateInput(draft.opensAt);
                        session.endInput = sessionDateInput(draft.closesAt);
                    }
                }
            }
            this.completedBracketBaseline = item.status === 'complete' ? this.completedBracketSettings() : null;
            this.showValidationErrors = false;
            this.fieldErrors = {};
        }
        catch (error) {
            if (!signal.aborted) this.error = this.message(error);
        }
        finally {
            this.changeDetector.markForCheck();
        }
    }
    modalSaving = '';
    modalErrors: Record<string, string> = {};
    private modalRetry: ((schedule?: RestartSchedule) => Promise<void>) | null = null;
    private async persistModalPatch(patch: Record<string, unknown>, resetHistory = false, schedule?: RestartSchedule): Promise<void> {
        if (!this.editingId) {
            const result = await this.bracketsApi.saveDraft(null, { title: this.title, artist: this.artist, ...patch });
            this.editingId = result.bracketId;
            this.editingStatus = 'draft';
            this.sessionStoredDraft = true;
            return;
        }
        const [stored, sessions] = await Promise.all([this.bracketsApi.get(this.editingId), this.bracketsApi.getSessions(this.editingId)]);
        const scoped = { ...patch };
        if (Array.isArray(scoped['songs'])) {
            const seeds = scoped['songs'] as BracketSong[];
            scoped['songs'] = (stored.songs ?? []).map(song => ({ ...song, assignedSeed: seeds.find(item => item.bracketSongId === song.bracketSongId)?.assignedSeed ?? null }));
        }
        if (Object.keys(patch).length === 1 && patch['randomizationMode'] !== undefined &&
            sessions.sessions.every(session => !session.matchupCount) && sessions.status !== 'complete') {
            await this.bracketsApi.saveUndrawnRandomization(this.editingId, patch['randomizationMode'] as RandomizationMode);
            return;
        }
        if (sessions.isDraft) {
            await this.bracketsApi.saveDraft(this.editingId, { ...stored, ...scoped });
            this.sessionStoredDraft = true;
        }
        else {
            await this.bracketsApi.update(this.editingId, { ...stored, ...scoped, anonymous: !!stored.anonymous, startAt: stored.startAt ?? '', resetHistory, ...schedule } as BracketInput);
            const fresh = await this.bracketsApi.getSessions(this.editingId);
            this.setSessionData(fresh);
            if (schedule) {
                this.startAt = this.toLocalInput(schedule.startAt);
                this.finaleDate = schedule.finaleAt ?? '';
                this.scheduleBaseline = this.currentSessionSettings();
                this.lastPreviewTimingKey = sessionTimingKey(this.scheduleBaseline);
            }
            this.editingStatus = fresh.status;
            const freshBracket = await this.bracketsApi.get(this.editingId);
            this.songs = this.songs.map(song => {
                const fresh = freshBracket.songs?.find(item => item.title === song.title);
                if (!fresh)
                    return song;
                const snapshot = this.songSettingsSnapshot;
                if (snapshot && song.bracketSongId != null && fresh.bracketSongId != null && snapshot.seeds.has(song.bracketSongId))
                    snapshot.seeds.set(fresh.bracketSongId, snapshot.seeds.get(song.bracketSongId)!);
                return { ...song, bracketSongId: fresh.bracketSongId, seed: fresh.seed, position: fresh.position };
            });
            this.syncSongs();
        }
    }
    private async saveModalSettings(key: string, label: string, patch: Record<string, unknown>, dialog: HTMLDialogElement | undefined, after?: () => void, reset = false, schedule?: RestartSchedule): Promise<void> {
        if (this.modalSaving)
            return;
        this.modalSaving = key;
        this.modalErrors[key] = '';
        try {
            await this.persistModalPatch(patch, reset, schedule);
            after?.();
            const snapshot = this.songSettingsSnapshot;
            if (snapshot) {
                if (patch['songCount'] !== undefined)
                    snapshot.songCount = Number(patch['songCount']);
                if (patch['seedingSize'] !== undefined) {
                    snapshot.useSeeds = patch['seedingSize'] !== null;
                    if (patch['seedingSize'] !== null)
                        snapshot.seedingSize = Number(patch['seedingSize']);
                }
                if (Array.isArray(patch['songs']))
                    snapshot.seeds = new Map(this.songs.filter(song => song.bracketSongId != null).map(song => [song.bracketSongId!, song.assignedSeed ?? null]));
            }
            this.modalSaving = '';
            this.changeDetector.detectChanges();
            dialog?.close();
            this.showSessionToast(label + ' Saved', 'success');
        }
        catch (error) {
            if (this.offerHistoryReset(error, 'modal'))
                this.modalRetry = newSchedule => this.saveModalSettings(key, label, patch, dialog, after, true, newSchedule);
            else
                this.modalErrors[key] = this.message(error);
        }
        finally {
            this.modalSaving = '';
            this.changeDetector.markForCheck();
        }
    }
    get hasSongManagerChanges(): boolean {
        return this.songSlots.some(slot => !!slot.query.trim() || slot.song !== null) || this.hasSongSeedChanges;
    }

    private get hasSongSeedChanges(): boolean {
        const seeds = this.songSettingsSnapshot?.seeds;
        return !!seeds && this.songs.some(song => song.bracketSongId != null && seeds.has(song.bracketSongId) &&
            (song.assignedSeed ?? null) !== seeds.get(song.bracketSongId));
    }

    saveSongSettings(): Promise<void> {
        if (!this.hasSongManagerChanges) {
            this.closeSongsManager();
            return Promise.resolve();
        }
        if (this.songSlots.some(slot => slot.query.trim() && !slot.song)) {
            this.modalErrors['songs'] = 'Choose a Spotify result for each search you entered, or clear the search.';
            return Promise.resolve();
        }
        if (this.stagedSlotCount) {
            if (this.hasSongSeedChanges) {
                this.modalErrors['songs'] = 'Save seed changes separately from new tracks. Restore the seed values or remove the new selections.';
                return Promise.resolve();
            }
            return this.saveSongSlots();
        }
        return this.saveModalSettings('songs', 'Song Settings', { songCount: this.songCount, seedingSize: this.useSeeds ? this.seedingSize : null, tiebreakerOption: this.tiebreakerOption, songs: this.songs }, this.songsManagerDialog?.nativeElement);
    }
    sessionPlaylists: SessionPlaylist[] = [];
    playlistDraft: SessionPlaylist[] = [];
    playlistWeeks: Array<{ weekNumber: number; label: string; matchups: Array<{ label: string; songA: string | null; songB: string | null }> }> = [];
    get hasBracketPlaylist(): boolean { return this.playlistDraft.some(row => row.weekNumber === null); }
    @ViewChild('playlistsDialog')
    playlistsDialog?: ElementRef<HTMLDialogElement>;
    get assignedPlaylistCount(): number { return this.sessionPlaylists.filter(row => row.playlistUrl.trim()).length; }
    private sessionPlaylistsPayload(): SessionPlaylist[] {
        return this.sessionPlaylists.filter(row => row.weekNumber === null || !this.sessions.length || this.sessions.some(session => session.weekNumber === row.weekNumber));
    }
    playlistsSaving = false;
    playlistsError = '';
    playlistSongsLoading = false;
    playlistSongsError = '';
    async openPlaylists(): Promise<void> {
        this.updateSessionPreview();
        this.modalErrors['playlists'] = '';
        this.playlistsError = '';
        this.playlistSongsError = '';
        const isLive = !!this.editingId && !this.sessionStoredDraft;
        this.playlistSongsLoading = isLive;
        const availableWeeks = isLive ? this.savedSessions : this.sessions;
        this.playlistDraft = this.sessionPlaylists.filter(row => row.playlistUrl.trim()).map(row => ({ ...row }));
        this.playlistWeeks = availableWeeks.map(session => ({
            weekNumber: session.weekNumber,
            label: `Session ${session.weekNumber} · ${session.roundName}${session.isFinale ? ' (Finale)' : ''}`,
            matchups: []
        }));
        this.playlistsDialog?.nativeElement.showModal();
        let stored: BracketSession[] = [];
        try {
            if (isLive && this.editingId) {
                const data = await this.bracketsApi.getSessions(this.editingId);
                stored = data.sessions;
            }
        }
        catch (error) {
            this.playlistSongsError = this.message(error);
        }
        for (const row of this.playlistWeeks) {
            const session = availableWeeks.find(week => week.weekNumber === row.weekNumber)!;
            const saved = stored.find(week => week.weekNumber === row.weekNumber)?.matchups;
            const firstRoundOffset = availableWeeks.filter(week => week.roundNumber === 1 && week.weekNumber < row.weekNumber).reduce((total, week) => total + week.matchupCount * 2, 0);
            row.matchups = Array.from({ length: session.matchupCount }, (_, index) => {
                const actual = saved?.[index];
                const canPreview = !isLive && session.roundNumber === 1 && !this.useSeeds && !this.randomizeSongs;
                return {
                    label: `Matchup ${actual?.matchupNumber ?? index + 1}`,
                    songA: canPreview ? this.songs[firstRoundOffset + index * 2]?.title ?? null : actual?.songA ?? null,
                    songB: canPreview ? this.songs[firstRoundOffset + index * 2 + 1]?.title ?? null : actual?.songB ?? null
                };
            });
        }
        this.playlistSongsLoading = false;
        this.changeDetector.markForCheck();
    }
    hasPlaylistWeek(weekNumber: number): boolean { return this.playlistWeeks.some(week => week.weekNumber === weekNumber); }
    addPlaylist(): void {
        const firstWeek = this.playlistWeeks[0];
        if (!firstWeek && this.hasBracketPlaylist)
            return;
        this.playlistDraft.push({ weekNumber: firstWeek?.weekNumber ?? null, playlistName: '', playlistUrl: '' });
    }
    removePlaylist(index: number): void {
        this.playlistDraft.splice(index, 1);
    }
    closePlaylists(): void {
        if (!this.playlistsSaving && !this.modalSaving)
            this.playlistsDialog?.nativeElement.close();
    }
    async applyPlaylists(): Promise<void> {
        if (this.playlistsSaving || this.modalSaving)
            return;
        this.playlistsError = '';
        const changes = this.playlistDraft.map(({ weekNumber, playlistName, playlistUrl }) => ({ weekNumber, playlistName: playlistName.trim(), playlistUrl: playlistUrl.trim() }));
        if (this.editingId && !this.sessionStoredDraft) {
            this.playlistsSaving = true;
            try {
                const result = await this.bracketsApi.saveSessionPlaylists(this.editingId, changes);
                this.sessionPlaylists = result.sessionPlaylists;
                this.playlistsSaving = false;
                this.changeDetector.detectChanges();
                this.closePlaylists();
                this.showSessionToast('Playlists Saved', 'success');
            }
            catch (error) {
                this.playlistsError = this.message(error);
            }
            finally {
                this.playlistsSaving = false;
                this.changeDetector.markForCheck();
            }
        }
        else {
            await this.saveModalSettings('playlists', 'Playlists', { sessionPlaylists: changes }, this.playlistsDialog?.nativeElement, () => { this.sessionPlaylists = changes; });
        }
    }
    @ViewChild('sessionSettingsDialog')
    sessionSettingsDialog?: ElementRef<HTMLDialogElement>;
    get canEditSessionSettings(): boolean { return this.isSuper || this.editingStatus !== 'complete'; }
    openSessionSettings(): void {
        if (!this.canEditSessionSettings)
            return;
        this.clearSessionToast();
        this.updateSessionPreview();
        this.sessionSettingsDialog?.nativeElement.showModal();
        this.sessionModalOpen = true;
    }
    closeSessionSettings(): void {
        if (!this.sessionsSaving && !this.saving) {
            this.sessionSettingsDialog?.nativeElement.close();
            this.sessionModalOpen = false;
        }
    }
    sessions: Array<BracketSession & {
        startInput: string;
        endInput: string;
    }> = [];
    sessionsPaused = false;
    sessionsSaving = false;
    sessionsError = '';
    sessionsNotice = '';
    get onlineSessions(): typeof this.sessions { return this.sessions.filter(session => !session.isFinale); }
    get revertibleSessions(): BracketSession[] {
        if (this.editingStatus !== 'active' || this.sessionsPaused || this.sessionSettingsNeedSaving)
            return [];
        const sessions: BracketSession[] = [];
        for (const session of this.savedSessions) {
            if (!session.isFinale && (session.state === 'Decided' || session.state === 'Awaiting results'))
                sessions.push(session);
            if (session.state !== 'Decided')
                break;
        }
        return sessions;
    }
    get revertibleSessionIds(): number[] { return this.revertibleSessions.map(session => session.weekId); }
    @ViewChild('revertSessionDialog') private revertSessionDialog?: ElementRef<HTMLDialogElement>;
    revertTarget: BracketSession | null = null;
    revertSessionError = '';
    openRevertSession(session: BracketSession): void {
        if (this.sessionsSaving || !this.revertibleSessionIds.includes(session.weekId))
            return;
        this.revertTarget = session;
        this.revertSessionError = '';
        this.revertSessionDialog?.nativeElement.showModal();
    }
    async confirmRevertSession(): Promise<void> {
        if (!this.editingId || !this.revertTarget || this.sessionsSaving)
            return;
        this.sessionsSaving = true;
        this.revertSessionError = '';
        try {
            const sessionNumber = this.revertTarget.weekNumber;
            const data = await this.bracketsApi.revertSession(this.editingId, this.sessionsRevision, this.revertTarget.weekId);
            this.setSessionData(data);
            this.startAt = data.startAt ? this.toLocalInput(data.startAt) : '';
            this.editingStatus = data.status;
            this.scheduleBaseline = this.currentSessionSettings();
            this.lastPreviewTimingKey = sessionTimingKey(this.scheduleBaseline);
            this.revertSessionDialog?.nativeElement.close();
            this.showSessionToast(`Session ${sessionNumber} reopened for voting.`, 'success');
        } catch (error) {
            this.revertSessionError = this.message(error);
        } finally {
            this.sessionsSaving = false;
            this.changeDetector.markForCheck();
        }
    }
    get finaleSessionSummary(): {
        roundRange: string;
        matchupCount: number;
    } | null { return summarizeFinaleSessions(this.sessions); }
    get displayedSessionCount(): number { return this.onlineSessions.length + (this.finaleSessionSummary ? 1 : 0); }
    get projectedSessionCount(): number {
        if (this.sessions.length) return this.displayedSessionCount;
        const sessions = previewSessionSchedule(this.currentSessionSettings(), [], null);
        const onlineCount = sessions.filter(session => !session.isFinale).length;
        return onlineCount + (onlineCount < sessions.length ? 1 : 0);
    }
    private sessionStoredDraft = false;
    private savedSessions: BracketSession[] = [];
    private scheduleBaseline: SessionSettings | null = null;
    private lastPreviewTimingKey = '';
    private sessionsEffectiveAt = new Date();
    private currentSessionSettings(): SessionSettings { return { songCount: this.songCount, startAt: this.startAt, matchups: this.songsPerSession, minutes: this.noSessionTimer ? null : durationMinutes(this.durationValue, this.durationUnit), finaleRound: this.finaleStartRound, finaleDate: this.finaleDate }; }
    get sessionSettingsNeedSaving(): boolean { return !this.scheduleBaseline || JSON.stringify(this.currentSessionSettings()) !== JSON.stringify(this.scheduleBaseline); }
    changeSessionDuration(value: number): void { this.durationValue = value; this.updateSessionPreview(); }
    changeSessionDurationUnit(value: 'minutes' | 'hours' | 'days' | 'weeks'): void { this.durationUnit = value; this.updateSessionPreview(); }
    changeSessionTimerMode(value: boolean): void { this.noSessionTimer = value; this.updateSessionPreview(); }
    updateSessionPreview(): void {
        const settings = this.currentSessionSettings(), key = sessionTimingKey(settings);
        if (key !== this.lastPreviewTimingKey || !this.sessions.length) {
            this.sessions = previewSessionSchedule(settings, this.savedSessions, this.sessionStoredDraft ? null : this.scheduleBaseline, this.sessionsPaused ? this.sessionsEffectiveAt : new Date()).map(session => ({ ...session, startInput: sessionDateInput(session.opensAt), endInput: sessionDateInput(session.closesAt) }));
            this.lastPreviewTimingKey = key;
        }
        else
            this.sessions = this.sessions.map(session => ({ ...session, isFinale: settings.finaleRound != null && session.roundNumber >= settings.finaleRound, state: session.state === 'Decided' ? 'Decided' : settings.finaleRound != null && session.roundNumber >= settings.finaleRound ? 'Finale' : session.state === 'Finale' ? 'Upcoming' : session.state }));
        this.sessionsError = '';
        this.sessionsNotice = '';
    }
    private sessionSchedulePayload(): Array<{
        weekNumber: number;
        opensAt: string | null;
        closesAt: string | null;
    }> { return sessionSchedulePayload(this.sessions); }
    private changedSessionSchedule(): ReturnType<BracketsPageComponent['sessionSchedulePayload']> | undefined {
        if (!this.sessions.length)
            return undefined;
        const schedule = this.sessionSchedulePayload();
        return schedule.length !== this.savedSessions.length || schedule.some((session, i) => session.opensAt !== this.savedSessions[i]?.opensAt || session.closesAt !== this.savedSessions[i]?.closesAt) ? schedule : undefined;
    }
    private sessionsRevision = '';
    private setSessionData(data: BracketSessionsData): void {
        this.sessionStoredDraft = !!data.isDraft;
        this.savedSessions = data.sessions.map(session => ({ ...session }));
        this.sessionsEffectiveAt = data.effectiveAt ? new Date(data.effectiveAt) : new Date();
        this.sessions = sessionEditorRows(data.sessions);
        this.sessionsRevision = data.revision;
        this.sessionsPaused = data.paused;
    }
    sessionModalOpen = false;
    sessionToastMessage = '';
    sessionToastType: 'success' | 'error' = 'success';
    private sessionToastTimer?: ReturnType<typeof setTimeout>;
    clearSessionToast(): void {
        if (this.sessionToastTimer)
            clearTimeout(this.sessionToastTimer);
        this.sessionToastMessage = '';
    }
    private showSessionToast(message: string, type: 'success' | 'error'): void {
        this.clearSessionToast();
        this.sessionToastMessage = message;
        this.sessionToastType = type;
        if (type === 'success')
            this.sessionToastTimer = setTimeout(() => { this.sessionToastMessage = ''; this.changeDetector.markForCheck(); }, 5000);
    }
    ngOnDestroy(): void {
        this.medleyRequest?.abort();
        this.stopSlotYouTubeSearches();
        this.stopSlotSearch();
        this.cancelLogoSearch();
        this.youtubeLookupController?.abort();
        clearTimeout(this.spotifySearchTimer);
        this.spotifySearchController?.abort();
        this.readController.abort();
        this.routeSubscription?.unsubscribe();
        if (this.sessionToastTimer)
            clearTimeout(this.sessionToastTimer);
    }
    get canSaveSessionDates(): boolean { return this.canEditSessionSettings && this.sessions.length > 0; }
    private sessionSettingsPayload(): Record<string, unknown> {
        return { songCount: this.songCount, startAt: this.startAt ? new Date(this.startAt).toISOString() : null, songsPerSession: this.songsPerSession, sessionDurationMinutes: this.currentSessionSettings().minutes, durationValue: this.durationValue, durationUnit: this.durationUnit, finaleAt: this.finaleDate || null, finaleStartRound: this.finaleStartRound, sessionSchedule: this.sessionSchedulePayload() };
    }
    async saveSessionDates(resetHistory = false): Promise<void> {
        if (!this.canSaveSessionDates || this.sessionsSaving)
            return;
        this.sessionsSaving = true;
        this.sessionsError = '';
        this.sessionsNotice = '';
        this.error = '';
        this.clearSessionToast();
        try {
            if (!this.editingId || this.sessionStoredDraft) {
                await this.persistModalPatch(this.sessionSettingsPayload());
            }
            else if (this.sessionSettingsNeedSaving) {
                const stored = await this.bracketsApi.get(this.editingId);
                const payload = { ...stored, ...this.sessionSettingsPayload(), resetHistory, sessionPlaylists: stored.sessionPlaylists?.filter(row => row.weekNumber === null || this.sessions.some(session => session.weekNumber === row.weekNumber)), startAt: this.startAt ? new Date(this.startAt).toISOString() : '', anonymous: !!stored.anonymous, sessionScheduleRevision: this.sessionsRevision } as BracketInput;
                await this.bracketsApi.update(this.editingId, payload);
                const data = await this.bracketsApi.getSessions(this.editingId);
                this.setSessionData(data);
                this.editingStatus = data.status;
            }
            else {
                const schedule = this.sessionSchedulePayload();
                const data = await this.bracketsApi.saveSessions(this.editingId, this.sessionsRevision, this.sessions.map((session, i) => ({ weekId: session.weekId, opensAt: schedule[i].opensAt, closesAt: schedule[i].closesAt })));
                this.setSessionData(data);
                if (data.startAt)
                    this.startAt = this.toLocalInput(data.startAt);
                this.editingStatus = data.status;
            }
            this.scheduleBaseline = this.currentSessionSettings();
            this.lastPreviewTimingKey = sessionTimingKey(this.scheduleBaseline);
            this.sessionSettingsDialog?.nativeElement.close();
            this.sessionModalOpen = false;
            this.showSessionToast('Sessions Saved', 'success');
        }
        catch (error) {
            if (this.offerHistoryReset(error, 'modal'))
                this.modalRetry = () => this.saveSessionDates(true);
            else {
                this.sessionsError = this.message(error);
                this.showSessionToast(this.sessionsError, 'error');
            }
        }
        finally {
            this.sessionsSaving = false;
            this.changeDetector.markForCheck();
        }
    }
    editingStatus: string | null = null;
    savingDraft = false;
    get canSaveDraft(): boolean { return this.editingStatus == null || this.editingStatus === 'draft'; }
    async saveAsDraft(): Promise<void> {
        if (this.saving || this.sessionsSaving || this.songSaving || !this.canSaveDraft)
            return;
        this.error = '';
        this.success = '';
        this.showValidationErrors = false;
        this.fieldErrors = {};
        if (this.votingReminderError) {
            this.goToWizardStep(4);
            return;
        }
        if (!this.artist.trim()) {
            this.error = 'Theme is required to save a draft.';
            this.goToWizardStep(0);
            return;
        }
        if(this.participantIds.length && !this.participantIds.some(id=>this.participantRoles[id]==='commissioner')) {
            this.error='Select at least one participant with the Commissioner role.';
            this.goToWizardStep(4);
            return;
        }
        this.saving = true;
        this.savingDraft = true;
        try {
            const duration = durationMinutes(this.durationValue, this.durationUnit);
            const result = await this.bracketsApi.saveDraft(this.editingId, { title: this.title, artist: this.artist, logoUrl: this.logoUrl, logoAttribution: this.logoAttribution, songCount: this.songCount, songs: this.songs, sessionPlaylists: this.sessionPlaylistsPayload(), participantIds: this.participantIds, participantRoles: this.participantRoles, startAt: this.startAt || null, songsPerSession: this.songsPerSession, sessionDurationMinutes: this.noSessionTimer ? null : duration, durationValue: this.durationValue, durationUnit: this.durationUnit, finaleAt: this.finaleDate || null, finaleStartRound: this.finaleStartRound, seedingSize: this.useSeeds ? this.seedingSize : null, randomizationMode: this.randomizationMode, tiebreakerOption: this.tiebreakerOption, automaticEmailsDisabled: this.automaticEmailsDisabled, votingReminderHours: this.votingReminderHoursToSave, anonymous: this.anonymous, sessionSchedule: this.sessions.length ? this.sessionSchedulePayload() : undefined });
            this.editingId = result.bracketId;
            this.editingStatus = 'draft';
            await this.router.navigate(['/manage/brackets'], { state: { message: 'Draft saved. You can reopen it and finish setting up the bracket later.' } });
        }
        catch (error) {
            this.error = this.message(error);
        }
        finally {
            this.saving = false;
            this.savingDraft = false;
            this.changeDetector.markForCheck();
        }
    }
    @ViewChild('submitBracketDialog')
    submitBracketDialog?: ElementRef<HTMLDialogElement>;
    cancelBracketSubmission(): void { this.submitBracketDialog?.nativeElement.close(); }
    async confirmBracketSubmission(): Promise<void> {
        if (this.saving || this.sessionsSaving || !this.submitBracketDialog?.nativeElement.open)
            return;
        this.submitBracketDialog.nativeElement.close();
        await this.save(false, true);
    }
    private bracketInput(resetHistory = false, schedule?: RestartSchedule): BracketInput {
        const sessionDurationMinutes = durationMinutes(this.durationValue, this.durationUnit);
        return { seedingSize: this.useSeeds ? this.seedingSize : null, logoUrl: this.logoUrl.trim() || null, logoAttribution: this.logoAttribution, finaleAt: this.finaleDate || null, finaleStartRound: this.finaleStartRound, resetHistory, automaticEmailsDisabled: this.automaticEmailsDisabled, votingReminderHours: this.votingReminderHoursToSave, anonymous: this.anonymous, randomizationMode: this.randomizationMode, title: this.title, artist: this.artist, songCount: this.songCount, songList: this.songList, songs: this.songs, sessionPlaylists: this.sessionPlaylistsPayload(), participantIds: this.participantIds, participantRoles: this.participantRoles, startAt: this.startAt ? new Date(this.startAt).toISOString() : '', songsPerSession: this.songsPerSession, tiebreakerOption: this.tiebreakerOption, sessionDurationMinutes: this.noSessionTimer ? null : sessionDurationMinutes, sessionSchedule: schedule ? undefined : this.changedSessionSchedule(), sessionScheduleRevision: this.savedSessions.length ? this.sessionsRevision : undefined, ...schedule };
    }
    async save(resetHistory = false, confirmed = false, schedule?: RestartSchedule): Promise<void> {
        if (this.saving || this.sessionsSaving || this.songSaving)
            return;
        this.error = '';
        this.success = '';
        if (this.editingId !== null && this.editingStatus === 'complete' &&
            this.completedBracketBaseline !== null && this.completedBracketSettings() === this.completedBracketBaseline) {
            this.fieldErrors = {};
            await this.saveCompletedLogo(this.editingId);
            return;
        }
        this.showValidationErrors = true;
        this.validationBannerDismissed = false;
        if (!this.validateFields()) {
            const errors = this.fieldErrors;
            this.goToWizardStep(errors.title || errors.artist ? 0 : errors.songList ? 1 : errors.startAt ? 3 : 4);
            return;
        }
        if (this.votingReminderError) {
            this.goToWizardStep(4);
            return;
        }
        if (!!this.finaleDate !== (this.finaleStartRound !== null)) {
            this.error = 'Choose both a Finale Date and a finale starting round, or leave both unset.';
            this.goToWizardStep(3);
            return;
        }
        const seedError = this.seedAssignmentError();
        if (seedError) {
            this.error = seedError;
            this.goToWizardStep(2);
            return;
        }
        if (this.finaleStartRound !== null && this.finaleStartRound > Math.log2(this.songCount)) {
            this.error = 'Choose a finale round available for this song count.';
            this.goToWizardStep(3);
            return;
        }
        if (!confirmed && !resetHistory) {
            this.submitBracketDialog?.nativeElement.showModal();
            return;
        }
        this.saving = true;
        try {
            const body = this.bracketInput(resetHistory, schedule);
            const wasEditing = this.editingId !== null;
            const result = wasEditing ? await this.bracketsApi.update(this.editingId!, body) : await this.bracketsApi.create(body);
            this.saving = false;
            this.success = (wasEditing ? 'Bracket updated.' : 'Bracket added.') + (result.invitations?.failed ? ' Some invitation emails failed. Open Edit bracket to retry.' : ' Invitations sent to new participants.');
            await this.router.navigate(['/manage/brackets'], { state: { message: this.success } });
        }
        catch (error) {
            if (!this.offerHistoryReset(error, 'bracket'))
                this.error = this.message(error);
        }
        finally {
            this.saving = false;
            this.changeDetector.markForCheck();
        }
    }
    @ViewChild('historyResetDialog')
    historyResetDialog?: ElementRef<HTMLDialogElement>;
    resetWarning = '';
    resetRequiresNewStart = false;
    resetStartAt = '';
    resetFinaleDate = '';
    resetScheduleError = '';
    pendingResetAction: 'bracket' | 'song' | 'remove' | 'order' | 'modal' | null = null;
    private offerHistoryReset(error: unknown, action: 'bracket' | 'song' | 'remove' | 'order' | 'modal'): boolean {
        if (!(error instanceof Error) || !('requiresReset' in error) || !error.requiresReset)
            return false;
        this.resetWarning = error.message;
        this.resetRequiresNewStart = error instanceof ApiError && error.details['requiresNewStart'] === true;
        this.resetStartAt = '';
        this.resetFinaleDate = this.finaleDate;
        this.resetScheduleError = '';
        this.pendingResetAction = action;
        this.historyResetDialog?.nativeElement.showModal();
        return true;
    }
    cancelHistoryReset(): void { this.modalRetry = null; this.pendingResetAction = null; this.historyResetDialog?.nativeElement.close(); }
    async confirmHistoryReset(): Promise<void> {
        let schedule: RestartSchedule | undefined;
        if (this.resetRequiresNewStart) {
            const start = new Date(this.resetStartAt);
            if (!(start.getTime() > Date.now()) || this.resetStartAt === this.startAt) {
                this.resetScheduleError = 'Choose a new future start date and time for Session 1.';
                return;
            }
            if (this.finaleStartRound !== null && (!this.resetFinaleDate || this.resetFinaleDate < this.resetStartAt.slice(0, 10))) {
                this.resetScheduleError = 'Choose a finale date on or after the new start date.';
                return;
            }
            schedule = { startAt: start.toISOString(), finaleAt: this.resetFinaleDate || null };
        }
        const action = this.pendingResetAction, retry = this.modalRetry;
        this.cancelHistoryReset();
        if (action === 'bracket')
            await this.save(true, false, schedule);
        else if (action === 'song')
            await this.addSong(true);
        else if (action === 'remove')
            await this.confirmRemoveSong(true);
        else if (action === 'order')
            await this.saveSongOrder(true);
        else if (action === 'modal' && retry)
            await retry(schedule);
    }
    pauseSavingId: number | null = null;
    @ViewChild(ResumeBracketDialogComponent) resumeDialog?: ResumeBracketDialogComponent;
    async bracketResumed(): Promise<void> { this.success='Session dates saved. Bracket resumed.'; await this.load(); }
    async togglePaused(bracket: BracketRecord): Promise<void> {
        if(bracket.pausedAt) { void this.resumeDialog?.open(bracket.bracketId); return; }
        this.pauseSavingId = bracket.bracketId;
        this.error = '';
        try {
            await this.bracketsApi.setPaused(bracket.bracketId, !bracket.pausedAt);
            await this.load();
        }
        catch (error) {
            this.error = this.message(error);
        }
        finally {
            this.pauseSavingId = null;
            this.changeDetector.markForCheck();
        }
    }
    duplicatingId: number | null = null;
    async duplicateBracket(bracket: BracketRecord): Promise<void> { await this.createDuplicate(bracket.bracketId); }
    async duplicateCurrentBracket(): Promise<void> {
        if (!this.editingId || this.votingReminderError)
            return;
        const duration = durationMinutes(this.durationValue, this.durationUnit);
        await this.createDuplicate(this.editingId, { title: this.title, artist: this.artist, logoUrl: this.logoUrl, logoAttribution: this.logoAttribution, songCount: this.songCount, songs: this.songs, sessionPlaylists: this.sessionPlaylistsPayload(), participantIds: this.participantIds, participantRoles: this.participantRoles, startAt: this.startAt || null, songsPerSession: this.songsPerSession, sessionDurationMinutes: this.noSessionTimer ? null : duration, durationValue: this.durationValue, durationUnit: this.durationUnit, finaleAt: this.finaleDate || null, finaleStartRound: this.finaleStartRound, seedingSize: this.useSeeds ? this.seedingSize : null, randomizationMode: this.randomizationMode, tiebreakerOption: this.tiebreakerOption, automaticEmailsDisabled: this.automaticEmailsDisabled, votingReminderHours: this.votingReminderHoursToSave, anonymous: this.anonymous, sessionSchedule: this.sessions.length ? this.sessionSchedulePayload() : undefined });
    }
    private async createDuplicate(bracketId: number, input: Record<string, unknown> = {}): Promise<void> {
        if (this.duplicatingId != null || this.saving || this.sessionsSaving)
            return;
        this.duplicatingId = bracketId;
        this.error = '';
        this.success = '';
        try {
            const copy = await this.bracketsApi.duplicate(bracketId, input);
            const records = await this.bracketsApi.getAll();
            this.brackets = records;
            const record = records.find(item => item.bracketId === copy.bracketId);
            if (record)
                await this.edit(record);
            this.success = `${copy.title} saved as a draft.`;
        }
        catch (error) {
            this.error = this.message(error);
        }
        finally {
            this.duplicatingId = null;
            this.changeDetector.markForCheck();
        }
    }
    readonly deletingBracketIds = new Set<number>();
    @ViewChild('deleteBracketDialog') deleteBracketDialog?: ElementRef<HTMLDialogElement>;
    bracketToDelete: BracketRecord | null = null;
    deleteError = '';
    get deletingBracket(): boolean {
        return !!this.bracketToDelete && this.deletingBracketIds.has(this.bracketToDelete.bracketId);
    }
    remove(bracket: BracketRecord): void {
        if (!this.isSuper || this.deletingBracket) return;
        this.bracketToDelete = bracket;
        this.deleteError = '';
        this.deleteBracketDialog?.nativeElement.showModal();
    }
    cancelBracketDeletion(): void {
        if (this.deletingBracket) return;
        this.deleteBracketDialog?.nativeElement.close();
        this.bracketToDelete = null;
        this.deleteError = '';
    }
    async confirmBracketDeletion(): Promise<void> {
        const bracket = this.bracketToDelete;
        if (!this.isSuper || !bracket || this.deletingBracket) return;
        this.deleteError = '';
        this.error = '';
        this.success = '';
        this.deletingBracketIds.add(bracket.bracketId);
        try {
            await this.bracketsApi.remove(bracket.bracketId);
            this.brackets = this.brackets.filter(item => item.bracketId !== bracket.bracketId);
            this.deleteBracketDialog?.nativeElement.close();
            this.bracketToDelete = null;
            this.success = 'Bracket deleted.';
        }
        catch (error) {
            this.deleteError = this.message(error);
        }
        finally {
            this.deletingBracketIds.delete(bracket.bracketId);
            this.changeDetector.markForCheck();
        }
    }
    toggleParticipant(id: number, checked: boolean): void { this.participantEditor.toggle(id, checked); }
    refreshFieldErrors(): void {
        if (this.showValidationErrors)
            this.validateFields();
    }
    get enteredSongCount(): number { return enteredSongCount(this.songList); }
    closeForm(): void {
        if (this.sessionsSaving || this.saving)
            return;
        void this.router.navigate(['/manage/brackets']);
    }
    private validateFields(): boolean {
        this.fieldErrors = validateBracketSettings(this);
        if (!this.participantIds.some(id=>this.participantRoles[id]==='commissioner'))this.fieldErrors.participants='Select at least one participant with the Commissioner role.';
        return Object.keys(this.fieldErrors).length === 0;
    }
    private resetForm(): void { this.updateSpotifyQuery(''); this.resetYouTubeLookup(); this.participantRoles = {}; this.invitations = []; this.invitationNotice = ''; this.editingId = null; this.completedBracketBaseline = null; this.sessionPlaylists = []; this.playlistDraft = []; this.sessionStoredDraft = false; this.savedSessions = []; this.scheduleBaseline = null; this.lastPreviewTimingKey = ''; this.sessions = []; this.sessionsError = ''; this.sessionsNotice = ''; this.sessionsRevision = ''; this.editingStatus = null; this.useSeeds = false; this.seedingSize = 4; this.randomizationMode = 'none'; this.anonymous = false; this.automaticEmailsDisabled = false; this.sendVotingReminders = false; this.votingReminderHours = null; this.tiebreakerOption = 'admin_pick'; this.title = ''; this.artist = ''; this.logoUrl = ''; this.logoAttribution = null; this.songCount = 16; this.songList = ''; this.songs = []; this.songDraft = this.emptySong(); this.songError = ''; this.participantIds = []; this.startAt = ''; this.finaleDate = ''; this.finaleStartRound = null; this.songsPerSession = 2; this.noSessionTimer = false; this.durationValue = 1; this.durationUnit = 'weeks'; this.error = ''; this.success = ''; this.showValidationErrors = false; this.fieldErrors = {}; }
    private setDuration(minutes: number): void {
        if (minutes % 10080 === 0) {
            this.durationUnit = 'weeks';
            this.durationValue = minutes / 10080;
        }
        else if (minutes % 1440 === 0) {
            this.durationUnit = 'days';
            this.durationValue = minutes / 1440;
        }
        else if (minutes % 60 === 0) {
            this.durationUnit = 'hours';
            this.durationValue = minutes / 60;
        }
        else {
            this.durationUnit = 'minutes';
            this.durationValue = minutes;
        }
    }
    private toLocalInput(value: string): string { const date = new Date(value); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
    private message(error: unknown): string { return apiErrorMessage(error); }
}
