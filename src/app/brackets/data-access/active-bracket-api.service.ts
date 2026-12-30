import type { BracketMedleyTrack, BracketLogoAttribution, SessionPlaylist, TiebreakerOption } from './bracket.model';
import {BracketSession} from './bracket.model';
import { apiRequest } from '../../shared/data-access/api-client';
import { Injectable } from '@angular/core';

export interface VotingSong {
  medleyTracks?: BracketMedleyTrack[] | null;
  albumCoverUrl: string | null;
  boxColor?: string | null;
  entryId: number | null;
  title: string;
  album: string | null;
  artist?: string | null;
  category?: string | null;
  year: number | null;
  seed: number | null;
  youtubeUrl: string | null;
  spotifyUrl: string | null;
}

export interface VotingMatchup {
  matchupId: number;
  matchupNumber: number;
  nextMatchupId: number | null;
  drawPending: boolean;
  roundNumber: number;
  bracketSongATitle: string;
  bracketSongBTitle: string;
  shortSongALabel?: string;
  shortSongBLabel?: string;
  songA: VotingSong;
  songB: VotingSong;
  winnerEntryId: number | null;
  voteCountA?: number;
  voteCountB?: number;
  reportedVoteCountA?: number | null;
  reportedVoteCountB?: number | null;
  tieExplanation?: string | null;
  tieOverrideExplanation?: string | null;
  randomTiebreakerVoteEntryId: number | null;
  winnerTitle: string | null;
  selectedEntryId: number | null;
  comment: string | null;
  ballots: Array<{ userId?: number | null; displayName: string; selectedEntryId: number; comment?: string | null }>;
}

export interface VotingWeek {
  weekNumber: number;
  roundNumber: number;
  roundName: string;
  opensAt: string | null;
  closesAt: string | null;
  isCurrent: boolean;
  isReady: boolean;
  isClosed: boolean;
  isUpcoming: boolean;
  matchups: VotingMatchup[];
}

export interface ActiveBracketVotingData {
  canManage?:boolean;
  canChat?:boolean;
  isCommissioner?:boolean;
  canParticipateOnline?: boolean;
  isUpcoming?: boolean;
  playlists?:SessionPlaylist[];
  invitationStatuses?: Array<{userId: number; displayName: string; status: 'accepted' | 'declined' | 'pending'}>;
  awaitingFinale: boolean;
  canViewBallots: boolean;
  ballotEditingRound: number | null;
  bracket: { hasMultipleArtists?: boolean | number; tiebreakerOption?: TiebreakerOption; showFullFirstRound?: boolean | number; automaticEmailsDisabled?:boolean; startAt?: string | null; bracketId: number; title: string; artist: string; logoUrl?: string | null; logoAttribution?: BracketLogoAttribution | null; bracketYear: number | null; status: string; sessionDurationMinutes: number | null; finaleAt: string | null; finaleStartRound: number | null; finaleSessionStartRound?: number | null; finaleStatus?: string | null; pausedAt: string | null; randomizationMode: 'none' | 'round1' | 'each_round'; songCount: number };
  finaleModeActive: boolean;
  currentWeekNumber: number | null;
  weeks: VotingWeek[];
}

export interface AdvanceWeekPlan {revision:string;sessions:BracketSession[];weekId:number;weekNumber:number;nextWeekId:number|null;nextWeekNumber:number|null;nextClosesAt:string|null;noTimer:boolean;waitingOn?:Array<{userId:number;displayName:string}>;}

@Injectable({ providedIn: 'root' })
export class ActiveBracketApiService {
  setFirstRoundVisibility(bracketId: number, showFullFirstRound: boolean): Promise<{ showFullFirstRound: boolean }> {
    return apiRequest(`/api/admin/brackets/${bracketId}/first-round-visibility`, {method: 'PUT', json: {showFullFirstRound}});
  }
  setAutomaticEmailsDisabled(bracketId:number, automaticEmailsDisabled:boolean): Promise<{automaticEmailsDisabled:boolean}> {
    return apiRequest(`/api/admin/brackets/${bracketId}/automatic-emails`, {method:'PUT',json:{automaticEmailsDisabled}});
  }
  getVotingPage(bracketId: number, signal?: AbortSignal): Promise<ActiveBracketVotingData> {
    return apiRequest(`/api/brackets/${bracketId}/voting`, {signal});
  }
  getAdvanceWeekPlan(bracketId: number, signal?: AbortSignal): Promise<AdvanceWeekPlan> {
    return apiRequest(`/api/admin/brackets/${bracketId}/advance-week`, {signal});
  }
  async advanceWeek(bracketId: number, weekId: number, nextClosesAt: string | null, schedule?:{revision:string;nextStartsNow:boolean;sessions:Array<{weekId:number;opensAt:string|null;closesAt:string|null}>}): Promise<void> {
    await apiRequest(`/api/admin/brackets/${bracketId}/advance-week`, {method: 'POST', json: {weekId, nextClosesAt, ...schedule}});
  }
  async setPaused(bracketId: number, paused: boolean): Promise<void> {
    await apiRequest(`/api/admin/brackets/${bracketId}/${paused ? 'pause' : 'resume'}`, {method: 'POST'});
  }
  async saveVote(matchupId: number, userId: number, selectedEntryId: number, comment: string): Promise<void> {
    await apiRequest(`/api/matchups/${matchupId}/votes`, {method: 'POST', json: {userId, selectedEntryId, comment}});
  }
}
