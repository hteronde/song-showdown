export interface User {
  id: string;
  name: string;
  initials: string;
  color: string;
}

export interface UserRecord {
  userId: number;
  groupId: number;
  displayName: string;
  email: string;
  user_role: 'super' | 'viewer';
  joinedAt: string;
}

export interface UserInput {
  displayName: string;
  email: string;
  user_role: 'super' | 'viewer';
}
