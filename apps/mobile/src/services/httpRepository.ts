import {
  eventRoomSchema,
  normalizeEmail,
  partnerCodeResponseSchema,
  photoUploadField,
  signUpResponseSchema,
  snapshotSchema,
  tokensSchema,
  uploadPhotoResponseSchema,
  validateInvite,
  type courses,
  type CreateActivityRequest,
  type PhotoDraft,
  type PostMessageRequest,
  type ProfilePatch,
  type RefreshTokenRequest,
  type RequestPasswordResetRequest,
  type ResendVerificationRequest,
  type SetCohostRequest,
  type SetJoinedRequest,
  type SetSavedRequest,
  type SignInRequest,
  type SignUpRequest,
  type Snapshot,
  personalDataConsentVersion,
  type DeleteAccountRequest,
} from '@unicore/shared';

import { ApiError, type ApiClient } from './apiClient';
import type { CampusRepository } from './contracts';
import { signedOutSnapshot } from './snapshot';

/** A photo of up to 5 MiB on a mobile network takes longer than an ordinary request. */
export const photoUploadTimeoutMs = 60_000;

/** Back in the foreground, an access token that expires sooner than this is renewed first. */
export const sessionRenewalMarginMs = 30_000;

export type HttpRepositoryOptions = {
  client: ApiClient;
  /** The photo as a Blob for the upload: photoFile.ts on a phone, photoFile.web.ts on web. */
  photoFile: (photo: PhotoDraft) => Blob | Promise<Blob>;
  now?: () => number;
};

const activityPath = (id: string) => `/activities/${encodeURIComponent(id)}`;
const memberPath = (id: string, userId: string) =>
  `${activityPath(id)}/members/${encodeURIComponent(userId)}`;

const isCourse = (course: string): course is (typeof courses)[number] => /^[1-6]$/.test(course);

/** CampusRepository over the UniCore API; apiClient gives errors the text for their code. */
export function createHttpRepository({
  client,
  photoFile,
  now = Date.now,
}: HttpRepositoryOptions): CampusRepository {
  async function load(): Promise<Snapshot> {
    if (!(await client.session())) return signedOutSnapshot();
    try {
      return await client.request('GET', '/snapshot', { schema: snapshotSchema });
    } catch (error) {
      // The server refused to renew the session on the way: the sign-in screen, not an error
      if (error instanceof ApiError && error.status === 401 && !(await client.session()))
        return signedOutSnapshot();
      throw error;
    }
  }

  return {
    load,
    async signIn(email, password, portal = 'student') {
      if (!password) throw new Error('Введи пароль');
      const tokens = await client.request('POST', '/auth/sign-in', {
        body: { email: normalizeEmail(email), password, portal } satisfies SignInRequest,
        schema: tokensSchema,
        auth: false,
      });
      await client.setSession(tokens);
      return load();
    },
    async signUp(email, password, name, partner) {
      const answer = await client.request('POST', '/auth/sign-up', {
        // The sign-in screen sends nothing until the consent box is checked
        body: {
          email: normalizeEmail(email),
          password,
          name,
          partner,
          consentVersion: personalDataConsentVersion,
        } satisfies SignUpRequest,
        schema: signUpResponseSchema,
        auth: false,
      });
      // The email has to be confirmed first: the sign-in screen asks for it
      if (!('accessToken' in answer)) return signedOutSnapshot();
      await client.setSession(answer);
      return load();
    },
    async resendConfirmation(email) {
      await client.request('POST', '/auth/resend-verification', {
        body: { email: normalizeEmail(email) } satisfies ResendVerificationRequest,
        auth: false,
      });
    },
    async requestPasswordReset(email) {
      await client.request('POST', '/auth/request-password-reset', {
        body: { email: normalizeEmail(email) } satisfies RequestPasswordResetRequest,
        auth: false,
      });
    },
    async deleteAccount(password) {
      if (!password) throw new Error('Введи пароль');
      await client.request('DELETE', '/account', {
        body: { password } satisfies DeleteAccountRequest,
      });
      // The server has ended the session with the account: only this device still holds it
      await client.clearSession();
      return signedOutSnapshot();
    },
    async signOut() {
      const session = await client.session();
      // Forgotten on this device first, so a failed request can't keep anyone signed in
      await client.clearSession();
      if (session) {
        await client
          .request('POST', '/auth/sign-out', {
            body: { refreshToken: session.refreshToken } satisfies RefreshTokenRequest,
            auth: false,
          })
          // Not revoked on the server: the token is gone from the device and expires there
          .catch(() => {});
      }
      return signedOutSnapshot();
    },
    subscribe(listener) {
      return client.onSessionChange(() => listener());
    },
    async setForeground(foreground) {
      if (!foreground) return;
      const session = await client.session();
      if (!session || session.expiresAt - now() > sessionRenewalMarginMs) return;
      // Shared with any request that gets a 401 meanwhile. A refused refresh signs out through
      // onSessionChange; no connection keeps the session, and the next 401 renews it.
      await client.refresh().catch(() => {});
    },
    async updateProfile(profile) {
      let patch: ProfilePatch;
      if (profile.accountKind === 'partner') {
        if (!profile.name.trim() || !profile.company?.trim())
          throw new Error('Укажи имя и компанию');
        patch = {
          name: profile.name,
          bio: profile.bio,
          company: profile.company,
          companyAbout: profile.companyAbout ?? '',
        };
      } else {
        if (!profile.name.trim() || !profile.faculty.trim() || !profile.group.trim())
          throw new Error('Заполни имя, институт и группу');
        if (!isCourse(profile.course)) throw new Error('Укажи курс от 1 до 6');
        patch = {
          name: profile.name,
          faculty: profile.faculty,
          course: profile.course,
          group: profile.group,
          bio: profile.bio,
          interests: profile.interests,
        };
      }
      await client.request('PATCH', '/profile', { body: patch });
      return load();
    },
    async setTheme(theme) {
      await client.request('PATCH', '/profile', { body: { theme } satisfies ProfilePatch });
      return load();
    },
    async toggleSaved(id, saved) {
      const desired = saved ?? !(await load()).savedIds.includes(id);
      await client.request('PUT', `${activityPath(id)}/saved`, {
        body: { saved: desired } satisfies SetSavedRequest,
      });
      return load();
    },
    async toggleJoined(id, joined) {
      const desired = joined ?? !(await load()).joinedIds.includes(id);
      await client.request('PUT', `${activityPath(id)}/membership`, {
        body: { joined: desired } satisfies SetJoinedRequest,
      });
      return load();
    },
    async createInvite(input) {
      const error = validateInvite(input);
      if (error) throw new Error(error);
      // One at a time: photoIds keep the order the author chose
      const photoIds: string[] = [];
      for (const photo of input.photos ?? []) {
        const form = new FormData();
        form.append(photoUploadField, await photoFile(photo));
        const { id } = await client.request('POST', '/photos', {
          body: form,
          schema: uploadPhotoResponseSchema,
          timeoutMs: photoUploadTimeoutMs,
        });
        photoIds.push(id);
      }
      // If this fails, the uploaded photos stay unattached and the server removes them in a day
      await client.request('POST', '/activities', {
        body: {
          title: input.title,
          description: input.description,
          location: input.location,
          category: input.category,
          startsAt: input.startsAt,
          capacity: input.capacity,
          priceRub: input.priceRub ?? 0,
          coordinates: input.coordinates ?? null,
          tags: input.tags ?? [],
          // The server checks the badge against the list
          partnerBadge: input.partnerBadge as CreateActivityRequest['partnerBadge'],
          organizationId: input.organizationId ?? null,
          photoIds,
        } satisfies CreateActivityRequest,
      });
      return load();
    },
    room: (id) => client.request('GET', `${activityPath(id)}/room`, { schema: eventRoomSchema }),
    async postMessage(id, body) {
      await client.request('POST', `${activityPath(id)}/messages`, {
        body: { body } satisfies PostMessageRequest,
      });
    },
    async setCohost(id, userId, enabled) {
      await client.request('PUT', `${memberPath(id, userId)}/cohost`, {
        body: { enabled } satisfies SetCohostRequest,
      });
      return load();
    },
    async removeMember(id, userId) {
      await client.request('DELETE', memberPath(id, userId));
      return load();
    },
    async issuePartnerCode() {
      const { code } = await client.request('POST', '/admin/partner-codes', {
        schema: partnerCodeResponseSchema,
      });
      return code;
    },
    reset: () => Promise.reject(new Error('Сброс общих данных из приложения недоступен')),
  };
}
