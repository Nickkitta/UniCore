import { EventRoom, InviteInput, Profile, Snapshot, ThemeId } from '@unicore/shared';

// The UI uses the same contract for remote data and the explicit offline mock mode
export interface CampusRepository {
  room(id: string): Promise<EventRoom>;
  setCohost(id: string, userId: string, enabled: boolean): Promise<Snapshot>;
  postMessage(id: string, body: string): Promise<void>;
  removeMember(id: string, userId: string): Promise<Snapshot>;
  load(): Promise<Snapshot>;
  signIn(email: string, password?: string, portal?: 'student' | 'partner'): Promise<Snapshot>;
  signUp(
    email: string,
    password: string,
    name: string,
    partner?: { company: string; code: string },
  ): Promise<Snapshot>;
  issuePartnerCode(): Promise<string>;
  resendConfirmation(email: string): Promise<void>;
  /**
   * Asks the server to mail a link to set a new password. Answers the same whether the account
   * exists or not; the new password is set on the server's page that the link opens.
   */
  requestPasswordReset(email: string): Promise<void>;
  subscribe?(listener: () => void): () => void;
  /**
   * The app came to the foreground (true) or went to the background (false). A remote adapter
   * keeps its session fresh here, so the reload after a long pause doesn't start with a 401.
   */
  setForeground?(foreground: boolean): Promise<void>;
  signOut(): Promise<Snapshot>;
  /**
   * Deletes the account and everything that is the person's, after the password once more;
   * signs out. Only with our own server (task 8.10).
   */
  deleteAccount(password: string): Promise<Snapshot>;
  updateProfile(profile: Profile): Promise<Snapshot>;
  setTheme(theme: ThemeId): Promise<Snapshot>;
  toggleSaved(id: string, saved?: boolean): Promise<Snapshot>;
  toggleJoined(id: string, joined?: boolean): Promise<Snapshot>;
  createInvite(input: InviteInput): Promise<Snapshot>;
  reset(): Promise<Snapshot>;
}
