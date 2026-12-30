import { apiRequest, ApiRequestOptions } from '../../shared/data-access/api-client';
import { Injectable } from '@angular/core';
import { RandomizationMode, SessionPlaylist, BracketSessionsData, BracketSong, BracketDetail, BracketInput, BracketLogoAttribution, BracketParticipant, BracketRecord } from './bracket.model';

export interface InvitationParticipant { bracket_role: 'member'|'commissioner'; userId:number; displayName:string; email:string; status:'pending'|'accepted'|'declined'; delivery:'unsent'|'sending'|'sent'|'failed'; sentAt:string|null; }
export interface CommonsLogo {
  title: string;
  thumbnailUrl: string;
  sourceUrl: string | null;
  creator: string | null;
  credit: string | null;
  licenseName: string | null;
  licenseUrl: string | null;
}

export type SpotifyAlbumTrack = Pick<SpotifyTrack, 'spotifyTrackId' | 'title' | 'artist' | 'spotifyUrl'>;

export interface SpotifyTrack {
  spotifyTrackId: string;
  title: string;
  artist: string;
  album: string;
  spotifyAlbumId?: string;
  year: number | null;
  albumCoverUrl: string | null;
  spotifyUrl: string | null;
}

export interface YouTubeVideo {
  title: string;
  channel: string;
  url: string;
}

export interface InvitationDelivery {sent:number;failed:number;}

@Injectable({ providedIn: 'root' })
export class BracketsApiService {
  private readonly baseUrl = '/api/admin/brackets';

  getInvitations(id:number):Promise<{participants:InvitationParticipant[]}> { return this.request(`${this.baseUrl}/${id}/invitations`); }
  sendInvitations(id:number):Promise<{participants:InvitationParticipant[];delivery:InvitationDelivery}> { return this.request(`${this.baseUrl}/${id}/invitations`,{method:'POST',timeoutMs:120000}); }

  async getAll(signal?: AbortSignal): Promise<BracketRecord[]> {
    const data = await this.request<{ brackets?: BracketRecord[] }>(this.baseUrl, {signal});
    return data.brackets ?? [];
  }

  saveParticipants(bracketId:number|null,input:{newParticipant?:{displayName:string;email:string};invitationChanges?:{userId:number;previousStatus:'pending'|'accepted'|'declined'|null;status:'accepted'|'declined'}[];participantRoles?:Record<number,'member'|'commissioner'>;participantIds:number[];changes:Array<{userId:number;email:string;previousEmail:string}>;title:string;artist:string}):Promise<{bracketId:number;participantIds:number[];addedParticipant?:BracketParticipant;members:Array<{userId:number;email:string}>;invitations?:InvitationDelivery;statusEmails?:InvitationDelivery}> {
    return this.request(`${this.baseUrl}${bracketId?'/'+bracketId:''}/participants`,{method:'PUT',body:JSON.stringify(input),timeoutMs:120000});
  }

  saveSessionPlaylists(bracketId:number,sessionPlaylists:SessionPlaylist[]):Promise<{sessionPlaylists:SessionPlaylist[]}> {
    return this.request(`${this.baseUrl}/${bracketId}/session-playlists`,{method:'PUT',body:JSON.stringify({sessionPlaylists})});
  }

  async getSessions(bracketId:number, signal?: AbortSignal):Promise<BracketSessionsData> {return this.request(`${this.baseUrl}/${bracketId}/sessions`, {signal});}
  revertSession(bracketId: number, revision: string, weekId: number): Promise<BracketSessionsData> {
    return this.request(`${this.baseUrl}/${bracketId}/sessions/revert`, {method:'POST', body:JSON.stringify({revision,weekId})});
  }
  async saveSessions(bracketId:number,revision:string,sessions:Array<{weekId:number;opensAt:string|null;closesAt:string|null}>):Promise<BracketSessionsData> {
    return this.request(`${this.baseUrl}/${bracketId}/sessions`,{method:'PUT',body:JSON.stringify({revision,sessions})});
  }

  async saveUndrawnRandomization(bracketId:number,randomizationMode:RandomizationMode):Promise<void> {
    await this.request(`${this.baseUrl}/${bracketId}/randomization`,{method:'PUT',body:JSON.stringify({randomizationMode})});
  }

  async saveDraftSessionSettings(bracketId:number,input:Record<string,unknown>):Promise<void> {
    await this.request(`${this.baseUrl}/${bracketId}/session-settings`,{method:'PUT',body:JSON.stringify(input)});
  }

  async getParticipants(signal?: AbortSignal, bracketId?: number): Promise<BracketParticipant[]> {
    const data = await this.request<{ members?: BracketParticipant[] }>(`${this.baseUrl}/participants${bracketId ? `?bracketId=${bracketId}` : ''}`, {signal});
    return data.members ?? [];
  }

  async saveParticipantEmails(changes: Array<{userId:number;email:string;previousEmail:string}>): Promise<Array<{userId:number;email:string}>> {
    const data = await this.request<{members:Array<{userId:number;email:string}>}>(`${this.baseUrl}/participants/emails`, {method:'PUT',body:JSON.stringify({changes})});
    return data.members;
  }

  async get(bracketId: number, signal?: AbortSignal): Promise<BracketDetail> {
    const data = await this.request<{ bracket: BracketDetail }>(`${this.baseUrl}/${bracketId}`, {signal});
    return data.bracket;
  }

  async saveDraft(bracketId: number|null,input:Record<string,unknown>):Promise<{bracketId:number}> {
    return this.request(`${this.baseUrl}${bracketId?'/'+bracketId:''}/draft`,{method:bracketId?'PUT':'POST',body:JSON.stringify(input)});
  }

  async create(input: BracketInput): Promise<{invitations?:InvitationDelivery;statusEmails?:InvitationDelivery}> {
    return this.request(this.baseUrl, { method: 'POST', body: JSON.stringify(input),timeoutMs:120000 });
  }

  async saveLogo(bracketId: number, logoUrl: string | null, logoAttribution: BracketLogoAttribution | null): Promise<void> {
    await this.request(`${this.baseUrl}/${bracketId}/logo`, { method: 'PUT', json: { logoUrl, logoAttribution } });
  }

  async update(bracketId: number, input: BracketInput): Promise<{invitations?:InvitationDelivery;statusEmails?:InvitationDelivery}> {
    return this.request(`${this.baseUrl}/${bracketId}`, { method: 'PUT', body: JSON.stringify(input),timeoutMs:120000 });
  }

  async saveSongs(bracketId: number | null, songs: BracketSong[], title: string, artist: string, resetHistory = false, metadataOnly = false): Promise<{ bracketId: number; songs: BracketSong[]; needsSetup: boolean }> {
    return this.request(`${this.baseUrl}${bracketId ? '/' + bracketId : ''}/songs`, { method: 'PUT', body: JSON.stringify({ songs, title, artist, resetHistory, metadataOnly }) });
  }

  searchLogos(bracketId: number | null, query: string, signal: AbortSignal): Promise<{ results: CommonsLogo[] }> {
    const path = bracketId === null ? this.baseUrl : `${this.baseUrl}/${bracketId}`;
    return this.request(`${path}/logo-search?${new URLSearchParams({ q: query })}`, { signal });
  }

  getSpotifyAlbumTracks(bracketId: number | null, albumId: string, signal: AbortSignal): Promise<{ tracks: SpotifyAlbumTrack[] }> {
    const path = bracketId === null ? this.baseUrl : `${this.baseUrl}/${bracketId}`;
    return this.request(`${path}/spotify-album-tracks?${new URLSearchParams({ albumId })}`, { signal });
  }

  searchSpotify(bracketId: number | null, query: string, signal: AbortSignal): Promise<{ tracks: SpotifyTrack[] }> {
    const path = bracketId === null ? this.baseUrl : `${this.baseUrl}/${bracketId}`;
    return this.request(`${path}/spotify-search?${new URLSearchParams({ q: query })}`, { signal });
  }

  searchYouTube(bracketId: number | null, title: string, artist: string, signal: AbortSignal): Promise<{ videos: YouTubeVideo[]; suggestedUrl: string | null }> {
    const path = bracketId === null ? this.baseUrl : `${this.baseUrl}/${bracketId}`;
    return this.request(`${path}/youtube-search?${new URLSearchParams({ title, artist })}`, { signal });
  }

  async setPaused(bracketId: number, paused: boolean): Promise<void> {
    await this.request(`${this.baseUrl}/${bracketId}/${paused ? 'pause' : 'resume'}`, { method: 'POST' });
  }

  async duplicate(bracketId:number,input:Record<string,unknown>={}):Promise<{bracketId:number;title:string;status:string}> {
    return this.request(`${this.baseUrl}/${bracketId}/duplicate`,{method:'POST',body:JSON.stringify(input)});
  }

  async remove(bracketId: number): Promise<void> {
    await this.request(`${this.baseUrl}/${bracketId}`, { method: 'DELETE' });
  }

  private request<T = unknown>(url: string, options: ApiRequestOptions = {}): Promise<T> {
    return apiRequest<T>(url, {errorMessage: 'Could not complete the bracket request.', ...options});
  }
}
