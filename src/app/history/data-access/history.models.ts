import type { BracketMedleyTrack, BracketLogoAttribution, TiebreakerOption } from '../../brackets/data-access/bracket.model';

export interface PastMatch {
  selectedEntryId?: number | null;
  comment?: string | null;
  matchupId: number;
  nextMatchupId: number | null;
  roundNumber: number;
  weekNumber: number;
  matchupNumber: number;
  left: string;
  leftArtist: string | null;
  leftMedleyTracks?: BracketMedleyTrack[] | null;
  leftBoxColor: string | null;
  rightBoxColor: string | null;
  rightArtist: string | null;
  rightMedleyTracks?: BracketMedleyTrack[] | null;
  leftAlbumCoverUrl: string | null;
  leftYoutubeUrl: string | null;
  leftSpotifyUrl: string | null;
  rightAlbumCoverUrl: string | null;
  rightYoutubeUrl: string | null;
  rightSpotifyUrl: string | null;
  right: string;
  winner: string;
  leftEntryId: number;
  rightEntryId: number;
  winnerEntryId: number | null;
  voteCountA?: number;
  voteCountB?: number;
  reportedVoteCountA?: number | null;
  reportedVoteCountB?: number | null;
  tieExplanation?: string | null;
  tieOverrideExplanation?: string | null;
  randomTiebreakerVoteEntryId: number | null;
  ballots: Array<{ userId: number | null; displayName?: string; selectedEntryId: number; comment?: string | null }>;
}

export interface PastRound {
  roundNumber: number;
  name: string;
  matches: PastMatch[];
}

export interface BracketHistoryInfo {
  tiebreakerOption?: TiebreakerOption;
  finaleAt?: string | null;
  finaleStartRound?: number | null;
  randomizationMode?: 'none' | 'round1' | 'each_round';
  bracketId: number;
  title: string;
  artist: string;
  logoUrl?: string | null;
  logoAttribution?: BracketLogoAttribution | null;
  bracketYear: number | null;
  status: string;
  groupName: string;
  songCount: number;
  roundCount: number;
}

export interface BracketHistoryListResponse {
  brackets: BracketHistoryInfo[];
}

export interface BracketHistoryResponse {
  canManage?:boolean;
  canChat?:boolean;
  canViewBallots: boolean;
  ballotEditingRound: number | null;
  bracket: BracketHistoryInfo;
  songs: string[];
  hasMultipleArtists?: boolean;
  playlists: Array<{
    playlistId: number;
    playlistName: string;
    playlistUrl: string;
    weekNumber: number | null;
  }>;
  champion: { title: string; album: string | null; year: number | null; albumCoverUrl: string | null } | null;
  finaleSession: { startRoundNumber: number; status: string } | null;
  participants: Array<{ userId: number; displayName: string; finaleParticipant: boolean; nonFinaleParticipant: boolean }>;
  rounds: Array<{
    roundId: number;
    roundNumber: number;
    name: string;
    matchups: Array<{
      selectedEntryId?: number | null;
      comment?: string | null;
  matchupId: number;
  nextMatchupId: number | null;
      weekNumber: number;
      matchupNumber: number;
      songA: { title: string; entryId: number; medleyTracks?: BracketMedleyTrack[] | null; boxColor?: string | null; artist?: string | null; album?: string | null; category?: string | null; albumCoverUrl: string | null; youtubeUrl: string | null; spotifyUrl: string | null } | null;
      songB: { title: string; entryId: number; medleyTracks?: BracketMedleyTrack[] | null; boxColor?: string | null; artist?: string | null; album?: string | null; category?: string | null; albumCoverUrl: string | null; youtubeUrl: string | null; spotifyUrl: string | null } | null;
      winner: { title: string; albumCoverUrl: string | null } | null;
      winnerEntryId: number | null;
  voteCountA?: number;
  voteCountB?: number;
  reportedVoteCountA?: number | null;
  reportedVoteCountB?: number | null;
      tieExplanation?: string | null;
      tieOverrideExplanation?: string | null;
      randomTiebreakerVoteEntryId: number | null;
      ballots: Array<{ userId: number | null; displayName?: string; selectedEntryId: number; comment?: string | null }>;
    }>;
  }>;
}

export interface FinaleOptions {
  rounds: Array<{ roundNumber: number; name: string }>;
  participants: Array<{ userId: number; displayName: string; voteCount: number; selectedByDefault: boolean }>;
  session: { startRoundNumber: number; status: string } | null;
}
