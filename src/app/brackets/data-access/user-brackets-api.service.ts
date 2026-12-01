import { apiRequest } from '../../shared/data-access/api-client';
import { Injectable } from '@angular/core';

export interface UserBracketLink {
  bracketId: number;
  title: string;
  artist: string;
  startAt: string | null;
  invitationStatus?: 'pending'|'accepted'|'declined';
  navigationStatus: 'active' | 'upcoming';
}

@Injectable({ providedIn: 'root' })
export class UserBracketsApiService {
  async getParticipating(signal?: AbortSignal): Promise<{brackets: UserBracketLink[]; hasBracketHistory: boolean}> {
    const payload = await apiRequest<{brackets?: UserBracketLink[]; hasBracketHistory?: boolean}>('/api/my/brackets', {signal});
    return {brackets: payload.brackets ?? [], hasBracketHistory: payload.hasBracketHistory === true};
  }
}
