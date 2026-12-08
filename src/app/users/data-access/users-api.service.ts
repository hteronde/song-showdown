import { Injectable } from '@angular/core';
import { apiRequest } from '../../shared/data-access/api-client';
import { UserInput, UserRecord } from './user.model';

@Injectable({ providedIn: 'root' })
export class UsersApiService {
  private readonly baseUrl = '/api/users';
  async getAll(signal?: AbortSignal): Promise<UserRecord[]> {
    const payload = await apiRequest<{members?: UserRecord[]}>(this.baseUrl, {signal});
    return payload.members ?? [];
  }
  async create(input: UserInput): Promise<void> {
    await apiRequest(this.baseUrl, {method: 'POST', json: input});
  }
  async update(userId: number, input: UserInput): Promise<void> {
    await apiRequest(`${this.baseUrl}/${userId}`, {method: 'PUT', json: input});
  }
  async remove(member: UserRecord): Promise<void> {
    await apiRequest(`${this.baseUrl}/${member.userId}`, {method: 'DELETE'});
  }
}
