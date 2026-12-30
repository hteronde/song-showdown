import { BracketLogoCreditComponent } from '../../brackets/ui/bracket-logo-credit.component';
import { BracketChatComponent } from '../../brackets/chat/bracket-chat.component';
import { Store } from '@ngrx/store';
import { HistoryActions } from '../../state/app.actions';
import { selectHistory } from '../../state/app.selectors';
import { VoteCommentTooltipComponent } from '../../brackets/ui/vote-comment-tooltip.component';
import { BracketTiebreakerComponent } from '../../brackets/ui/bracket-tiebreaker.component';
import { MatchupDialogDragDirective } from '../../brackets/ui/matchup-dialog-drag.directive';
import { bracketDisplayName } from '../../brackets/state/bracket-display-name';
import { analysisVotes, AnalysisVote, appendWinnerRound, AnalysisRound, BracketAnalysisComponent, BracketView, BracketViewToggleComponent } from '../../brackets/ui/bracket-analysis.component';
import { bracketGridRowCount, bracketRoundLabel, mirrorBracketRounds, positionalBracketLinks, scrollBracket, syncBracketScroll } from '../../brackets/ui/bracket-layout';
import { apiErrorMessage } from '../../shared/data-access/api-client';
import { BracketChampionComponent } from '../../brackets/ui/bracket-champion.component';
import { BracketConnectorsDirective } from '../../brackets/ui/bracket-connectors.directive';
import { AlbumColorsDirective } from '../../brackets/ui/album-colors.directive';
import { SongAlbumArtComponent } from '../../brackets/ui/song-album-art.component';
import { AdminBallotEditorComponent } from '../../brackets/ui/admin-ballot-editor.component';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ChangeDetectorRef, Component, ElementRef, inject, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import { BracketHistoryInfo, BracketHistoryResponse, FinaleOptions, PastMatch, PastRound } from '../data-access/history.models';
import { HistoryApiService } from '../data-access/history-api.service';
@Component({
    selector: 'app-history-page',
    standalone: true,
    imports: [BracketLogoCreditComponent, BracketChatComponent, VoteCommentTooltipComponent, BracketTiebreakerComponent, MatchupDialogDragDirective, RouterLink, BracketChampionComponent, BracketConnectorsDirective, CommonModule, FormsModule, AdminBallotEditorComponent, SongAlbumArtComponent, AlbumColorsDirective, BracketAnalysisComponent, BracketViewToggleComponent],
    templateUrl: './history-page.component.html',
    styleUrls: ['./history-page.component.css', '../../brackets/ui/bracket-layout.css', '../../brackets/ui/bracket-connectors.css']
})
export class HistoryPageComponent implements OnInit, OnDestroy {
    readonly bracketDisplayName = bracketDisplayName;
    constructor(private readonly historyApi: HistoryApiService, private readonly authApi: AuthApiService, private readonly changeDetector: ChangeDetectorRef, private readonly route: ActivatedRoute, private readonly router: Router) { }
    matchVotes(match: PastMatch, entryId: number): number {
        const reported = entryId === match.leftEntryId ? match.reportedVoteCountA : match.reportedVoteCountB;
        const aggregate = entryId === match.leftEntryId ? match.voteCountA : match.voteCountB;
        return reported ?? aggregate ?? match.ballots.filter(ballot => ballot.selectedEntryId === entryId).length;
    }
    matchTally(match: PastMatch): string {
        const left = this.matchVotes(match, match.leftEntryId), right = this.matchVotes(match, match.rightEntryId);
        return match.winnerEntryId === match.rightEntryId ? `${right}–${left} votes` : `${left}–${right} votes`;
    }
    get bracketView(): BracketView { return this.route.snapshot.data['bracketView'] === 'analysis' ? 'analysis' : 'bracket'; }
    analysisRounds: AnalysisRound[] = [];
    viewerId: number | null = null;
    participantAnalysisVotes: AnalysisVote[] = [];
    hasMultipleArtists = false;
    firstVisibleRound = 1;
    get visibleRounds(): PastRound[] { return this.historyRounds.filter(round => round.matches.length && round.roundNumber >= this.firstVisibleRound); }
    visibleRoundSpan(roundNumber: number): number { return 2 ** (roundNumber - (this.visibleRounds[0]?.roundNumber ?? 1)); }
    bracketRowCount(columns: PastRound[]): number {
        return bracketGridRowCount(columns, round => round.matches.length);
    }
    get bracketColumns(): PastRound[] {
        return mirrorBracketRounds(this.visibleRounds, round => round.matches, (round, matches) => ({...round, matches}));
    }
    get connectorMatches() {
        return this.selectedBracket?.randomizationMode === 'each_round'
            ? positionalBracketLinks(this.visibleRounds.map(round => round.matches))
            : this.visibleRounds.flatMap(round => round.matches);
    }
    trackBracketColumn(index: number, round: PastRound): string { return index + '-' + round.roundNumber; }
    trackMatch(_index: number, match: PastMatch): number { return match.matchupId; }
    readonly scrollBracket = scrollBracket;
    readonly syncBracketScroll = syncBracketScroll;
    bracketOverflows = false;
    private bracketResizeObserver?: ResizeObserver;

    @ViewChild('bracketBoard')
    set bracketBoard(ref: ElementRef<HTMLElement> | undefined) {
        this.bracketResizeObserver?.disconnect();
        const board = ref?.nativeElement;
        const viewport = board?.parentElement;
        if (!board || !viewport) return;

        this.bracketResizeObserver = new ResizeObserver(() => {
            const overflows = board.offsetWidth > viewport.clientWidth;
            if (this.bracketOverflows === overflows) return;
            this.bracketOverflows = overflows;
            this.changeDetector.markForCheck();
        });
        this.bracketResizeObserver.observe(board);
        this.bracketResizeObserver.observe(viewport);
    }
    @ViewChild('historyVotesDialog')
    historyVotesDialog?: ElementRef<HTMLDialogElement>;
    voteHistoryMatch: PastMatch | null = null;
    canViewBallots = true;
    readonly failedAlbumCovers = new Set<string>();
    albumCoverFailed(url: string): void { this.failedAlbumCovers.add(url); }
    openHistoryVotes(match: PastMatch): void {
        this.voteHistoryMatch = match;
        this.historyVotesDialog?.nativeElement.showModal();
    }
    closeHistoryVotes(): void { this.historyVotesDialog?.nativeElement.close(); }
    votersFor(match: PastMatch, entryId: number): PastMatch['ballots'] { return match.ballots.filter(ballot => ballot.selectedEntryId === entryId); }
    voterLabel(ballot: PastMatch['ballots'][number]): string {
        return ballot.displayName || this.bracketMembers.find(member => member.userId === ballot.userId)?.displayName || 'Participant';
    }
    unknownVoters(match: PastMatch): BracketHistoryResponse['participants'] {
        const finaleRound = !!this.finaleOptions?.session && match.roundNumber >= this.finaleStartRound;
        const recorded = new Set(match.ballots.filter(ballot => ballot.userId !== null).map(ballot => ballot.userId));
        return this.bracketMembers.filter(person => (finaleRound ? person.finaleParticipant : person.nonFinaleParticipant) && !recorded.has(person.userId));
    }
    editViewedVotes(match: PastMatch): void { this.closeHistoryVotes(); this.editHistoryMatch(match); }
    @ViewChild(AdminBallotEditorComponent)
    ballotEditor?: AdminBallotEditorComponent;
    ballotEditingRound = 1;
    canEditHistoryBallots(match: PastMatch): boolean { return this.isAdmin && match.roundNumber >= this.ballotEditingRound - 1 && (match.roundNumber <= this.ballotEditingRound || (this.selectedBracket?.status !== 'complete' && match.winnerEntryId == null)); }
    editHistoryMatch(match: PastMatch): void {
        if (!this.canEditHistoryBallots(match) || !this.selectedBracket)
            return;
        void this.ballotEditor?.open(this.selectedBracket.bracketId, match.matchupId);
    }
    async historyBallotsSaved(): Promise<void> {
        if (this.selectedBracket)
            await this.loadBracketDetails(this.selectedBracket.bracketId);
    }
    isBracketDetailOpen = false;
    private readonly store = inject(Store);
    readonly historyCatalog = this.store.selectSignal(selectHistory);
    selectedBracket: BracketHistoryInfo | null = null;
    bracketSongs: string[] = [];
    bracketPlaylists: BracketHistoryResponse['playlists'] = [];
    bracketChampion: BracketHistoryResponse['champion'] = null;
    celebrateChampion = false;
    historyRounds: PastRound[] = [];
    canChat = false;
    historyLoading = false;
    historyError = '';
    isAdmin = false;
    finaleSetupOpen = false;
    editParticipantsOpen = false;
    finaleOptions: FinaleOptions | null = null;
    bracketMembers: BracketHistoryResponse['participants'] = [];
    finaleParticipants: BracketHistoryResponse['participants'] = [];
    finaleRoundNumber = 1;
    finaleParticipantIds: number[] = [];
    nonFinaleParticipantIds: number[] = [];
    finaleSaving = false;
    finaleNotice = '';
    readonly adminUserId = 1;
    private permissionsReady: Promise<void> = Promise.resolve();
    get matchupCount(): number {
        return this.historyRounds.reduce((count, round) => count + round.matches.length, 0);
    }
    private readonly pageController = new AbortController();
    private detailController?: AbortController;
    private routeSubscriptions: Array<{unsubscribe(): void}> = [];
    ngOnDestroy(): void {
        this.bracketResizeObserver?.disconnect();
        this.pageController.abort();
        this.detailController?.abort();
        for (const subscription of this.routeSubscriptions) subscription.unsubscribe();
    }
    ngOnInit(): void {
        this.permissionsReady = this.loadPermissions();
        this.store.dispatch(HistoryActions.loadRequested());
        this.routeSubscriptions.push(this.route.queryParamMap.subscribe(params => {
            if (params.get('finale') === 'setup') {
                void this.permissionsReady.then(() => {
                    if (this.isAdmin && !this.pageController.signal.aborted) {
                        this.finaleSetupOpen = true;
                        this.changeDetector.markForCheck();
                    }
                });
            }
        }));
        this.routeSubscriptions.push(this.route.paramMap.subscribe(params => {
            const bracketId = Number(params.get('bracketId'));
            if (bracketId > 0) void this.loadBracketDetails(bracketId);
            else {
                this.detailController?.abort();
                this.isBracketDetailOpen = false;
                this.selectedBracket = null;
            }
        }));
    }
    private async loadPermissions(): Promise<void> {
        try {
            const user = await this.authApi.getCurrentUser(this.pageController.signal);
            this.viewerId = user?.userId ?? null;
            this.isAdmin = user?.user_role === 'super';
        }
        catch {
            this.isAdmin = false;
        }
        finally {
            if (!this.pageController.signal.aborted) this.changeDetector.markForCheck();
        }
    }
    async openBracket(bracket: BracketHistoryInfo): Promise<void> {
        await this.router.navigate(['/history', bracket.bracketId]);
    }
    async showAllBrackets(): Promise<void> {
        await this.router.navigate(['/history']);
    }
    private async loadBracketDetails(bracketId: number): Promise<void> {
        this.detailController?.abort();
        const controller = this.detailController = new AbortController();
        this.historyLoading = true;
        this.historyError = '';
        try {
            await this.permissionsReady;
            const payload = await this.historyApi.getBracket(bracketId, controller.signal);
            if (controller.signal.aborted) return;
            this.isAdmin = !!payload.canManage;
            if (payload.bracket.status !== 'complete' && (!this.isAdmin || this.bracketView === 'analysis')) {
                await this.router.navigate([this.isAdmin ? '/history' : '/brackets', bracketId], {replaceUrl: true});
                return;
            }
            const finaleOptions = await this.historyApi.getFinaleOptions(bracketId, controller.signal);
            if (controller.signal.aborted) return;
            if (this.selectedBracket?.bracketId !== payload.bracket.bracketId) {
                this.firstVisibleRound = 1;
                this.celebrateChampion = false;
            }
            this.celebrateChampion = this.celebrateChampion || (this.selectedBracket?.bracketId === payload.bracket.bracketId && this.selectedBracket?.status !== 'complete' && !!payload.champion);
            this.selectedBracket = payload.bracket;
            this.canChat = payload.canChat === true;
            this.ballotEditingRound = payload.ballotEditingRound ?? 1;
            this.bracketSongs = payload.songs;
            this.bracketPlaylists = payload.playlists;
            this.bracketChampion = payload.champion;
            this.canViewBallots = payload.canViewBallots !== false;
            this.finaleOptions = finaleOptions;
            this.bracketMembers = payload.participants;
            this.finaleParticipants = payload.participants.filter(person => person.finaleParticipant);
            this.nonFinaleParticipantIds = payload.participants.filter(person => person.nonFinaleParticipant).map(person => person.userId);
            this.finaleRoundNumber = payload.finaleSession?.startRoundNumber ?? payload.bracket.finaleStartRound ?? Math.max(1, payload.rounds.length - 3);
            this.finaleParticipantIds = this.finaleOptions.session
                ? this.finaleParticipants.map(person => person.userId)
                : this.finaleOptions.participants.filter(user => user.selectedByDefault).map(user => user.userId);
            this.hasMultipleArtists = payload.hasMultipleArtists === true;
            if (this.bracketView === 'analysis') {
                const analysisRounds = payload.rounds.map(round => ({
                    name: bracketRoundLabel(round.name),
                    slotCount: round.matchups.length * 2,
                    songs: round.matchups.flatMap(match => [match.songA, match.songB].filter(song => song != null))
                }));
                const winnerEntryId = payload.rounds.at(-1)?.matchups[0]?.winnerEntryId;
                this.analysisRounds = appendWinnerRound(analysisRounds, winnerEntryId);
                this.participantAnalysisVotes = payload.canViewBallots
                    ? payload.rounds.flatMap(round => round.matchups.flatMap(match =>
                        analysisVotes(match.matchupId, round.roundNumber, bracketRoundLabel(round.name), match.winnerEntryId, [match.songA, match.songB], match.ballots)))
                    : [];
            }
            this.historyRounds = payload.rounds.map(round => ({
                roundNumber: round.roundNumber,
                name: bracketRoundLabel(round.name),
                matches: round.matchups.map(match => ({
                    matchupId: match.matchupId,
                    nextMatchupId: match.nextMatchupId,
                    roundNumber: round.roundNumber,
                    weekNumber: match.weekNumber,
                    matchupNumber: match.matchupNumber,
                    left: match.songA?.title ?? 'TBD',
                    leftBoxColor: match.songA?.boxColor ?? null,
                    rightBoxColor: match.songB?.boxColor ?? null,
                    leftArtist: match.songA?.artist?.trim() || null,
                    leftMedleyTracks: match.songA?.medleyTracks,
                    rightArtist: match.songB?.artist?.trim() || null,
                    rightMedleyTracks: match.songB?.medleyTracks,
                    leftAlbumCoverUrl: match.songA?.albumCoverUrl ?? null,
                    leftYoutubeUrl: match.songA?.youtubeUrl ?? null,
                    leftSpotifyUrl: match.songA?.spotifyUrl ?? null,
                    rightAlbumCoverUrl: match.songB?.albumCoverUrl ?? null,
                    rightYoutubeUrl: match.songB?.youtubeUrl ?? null,
                    rightSpotifyUrl: match.songB?.spotifyUrl ?? null,
                    right: match.songB?.title ?? 'TBD',
                    winner: match.winner?.title ?? '',
                    leftEntryId: match.songA?.entryId ?? 0,
                    rightEntryId: match.songB?.entryId ?? 0,
                    winnerEntryId: match.winnerEntryId,
                    voteCountA: match.voteCountA,
                    voteCountB: match.voteCountB,
                    reportedVoteCountA: match.reportedVoteCountA,
                    reportedVoteCountB: match.reportedVoteCountB,
                    tieExplanation: match.tieExplanation,
                    tieOverrideExplanation: match.tieOverrideExplanation,
                    randomTiebreakerVoteEntryId: match.randomTiebreakerVoteEntryId,
                    selectedEntryId: match.selectedEntryId,
                    comment: match.comment,
                    ballots: match.ballots,
                })).sort((a, b) => a.weekNumber - b.weekNumber || a.matchupNumber - b.matchupNumber)
            }));
            this.isBracketDetailOpen = true;
        }
        catch (error) {
            if (!controller.signal.aborted) this.historyError = apiErrorMessage(error, 'Could not load bracket history.');
        }
        finally {
            if (!controller.signal.aborted) {
                this.historyLoading = false;
                this.changeDetector.markForCheck();
            }
        }
    }
    toggleParticipant(userId: number): void {
        this.finaleParticipantIds = this.finaleParticipantIds.includes(userId)
            ? this.finaleParticipantIds.filter(id => id !== userId) : [...this.finaleParticipantIds, userId];
    }
    openParticipantEditor(): void {
        this.finaleParticipantIds = this.finaleParticipants.map(person => person.userId);
        this.nonFinaleParticipantIds = this.bracketMembers.filter(person => person.nonFinaleParticipant).map(person => person.userId);
        this.editParticipantsOpen = true;
    }
    cancelParticipantEdits(): void {
        this.finaleParticipantIds = this.finaleParticipants.map(person => person.userId);
        this.nonFinaleParticipantIds = this.bracketMembers.filter(person => person.nonFinaleParticipant).map(person => person.userId);
        this.editParticipantsOpen = false;
    }
    toggleNonFinaleParticipant(userId: number): void {
        this.nonFinaleParticipantIds = this.nonFinaleParticipantIds.includes(userId)
            ? this.nonFinaleParticipantIds.filter(id => id !== userId) : [...this.nonFinaleParticipantIds, userId];
    }
    async saveParticipantEdits(): Promise<void> {
        if (!this.isAdmin || !this.selectedBracket || !this.finaleParticipantIds.length)
            return;
        this.finaleSaving = true;
        try {
            await this.historyApi.updateFinaleParticipants(this.selectedBracket.bracketId, this.adminUserId, this.finaleParticipantIds, this.nonFinaleParticipantIds);
            this.editParticipantsOpen = false;
            this.finaleNotice = 'Finale participants updated. Existing ballots from retained participants are preserved.';
            await this.refreshSelectedBracket();
        }
        catch (error) {
            this.historyError = error instanceof Error ? error.message : 'Could not update finale participants.';
        }
        finally {
            this.finaleSaving = false;
        }
    }
    get finaleSessionActive(): boolean { return this.finaleOptions?.session?.status === 'active'; }
    get finaleSessionPaused(): boolean { return this.finaleOptions?.session?.status === 'paused'; }
    matchupWeekLabel(match: PastMatch): string {
        const finaleRound = this.finaleOptions?.session?.startRoundNumber ?? this.selectedBracket?.finaleStartRound;
        return finaleRound != null && match.roundNumber >= finaleRound ? 'Finale Session' : `Session ${match.weekNumber}`;
    }
    get finaleStartRound(): number { return this.finaleOptions?.session?.startRoundNumber ?? 99; }
    get nextFinaleMatchupId(): number | null {
        if (!this.isAdmin || !this.finaleSessionActive || this.selectedBracket?.status === 'complete') return null;
        const round = this.historyRounds.find(round => round.roundNumber >= this.finaleStartRound
            && round.matches.some(match => match.winnerEntryId == null));
        if (!round || round.roundNumber > this.ballotEditingRound) return null;
        return round.matches.find(match => match.winnerEntryId == null && match.leftEntryId > 0 && match.rightEntryId > 0)?.matchupId ?? null;
    }
    async beginFinale(): Promise<void> {
        if (!this.isAdmin || !this.selectedBracket)
            return;
        this.finaleSaving = true;
        try {
            await this.historyApi.startFinale(this.selectedBracket.bracketId, this.adminUserId, this.finaleRoundNumber, this.finaleParticipantIds);
            await this.refreshSelectedBracket();
            this.finaleSetupOpen = false;
            this.finaleNotice = 'Finale mode is ready. Select a matchup to enter the in-person ballots.';
        }
        catch (error) {
            this.historyError = error instanceof Error ? error.message : 'Could not start finale mode.';
        }
        finally {
            this.finaleSaving = false;
        }
    }
    async exitFinale(): Promise<void> {
        if (!this.isAdmin || !this.selectedBracket)
            return;
        this.finaleSaving = true;
        try {
            await this.historyApi.setFinaleMode(this.selectedBracket.bracketId, this.adminUserId, 'exit');
            this.finaleNotice = 'Finale mode paused. Your recorded ballots and winners are saved.';
            await this.refreshSelectedBracket();
        }
        catch (error) {
            this.historyError = error instanceof Error ? error.message : 'Could not exit finale mode.';
        }
        finally {
            this.finaleSaving = false;
        }
    }
    async resumeFinale(): Promise<void> {
        if (!this.isAdmin || !this.selectedBracket)
            return;
        this.finaleSaving = true;
        try {
            await this.historyApi.setFinaleMode(this.selectedBracket.bracketId, this.adminUserId, 'resume');
            this.finaleNotice = 'Finale mode resumed.';
            await this.refreshSelectedBracket();
        }
        catch (error) {
            this.historyError = error instanceof Error ? error.message : 'Could not resume finale mode.';
        }
        finally {
            this.finaleSaving = false;
        }
    }
    private async refreshSelectedBracket(): Promise<void> {
        if (!this.selectedBracket)
            return;
        const bracket = this.selectedBracket;
        await this.loadBracketDetails(bracket.bracketId);
    }
}
