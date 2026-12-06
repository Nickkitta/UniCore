import { z } from 'zod';
import { accountKinds } from '../models.ts';
import { emailSchema, textSchema } from './common.ts';

// /v1/auth/*. The password length is checked by the server (UNICORE_WEAK_PASSWORD), not here.

/** A shorter password at sign-up is UNICORE_WEAK_PASSWORD; counted like `string.length`. */
export const minPasswordLength = 8;

/** POST /v1/auth/sign-in. The portal is checked against the account: UNICORE_WRONG_PORTAL. */
export const signInRequestSchema = z.object({
  email: emailSchema,
  password: z.string().min(1),
  portal: z.enum(accountKinds),
});
export type SignInRequest = z.infer<typeof signInRequestSchema>;

/**
 * POST /v1/auth/sign-up; `partner` registers a company with a code from an administrator.
 * `consentVersion` is the edition of the consent the person accepted: without it, or with an
 * older one, the server answers UNICORE_CONSENT_REQUIRED (a rule of its own, not the schema).
 */
export const signUpRequestSchema = z.object({
  email: emailSchema,
  password: z.string(),
  name: textSchema(1, 40),
  partner: z.object({ company: textSchema(1, 80), code: textSchema(1, 200) }).optional(),
  consentVersion: z.string().max(40).optional(),
});
export type SignUpRequest = z.infer<typeof signUpRequestSchema>;

/** A new session: sign-in, sign-up without email verification, refresh. */
export const tokensSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  /** Lifetime of the access token in seconds. */
  expiresIn: z.number(),
});
export type Tokens = z.infer<typeof tokensSchema>;

/** Sign-up answers with tokens, or asks to confirm the email first. */
export const signUpResponseSchema = z.union([
  tokensSchema,
  z.object({ verificationRequired: z.literal(true) }),
]);
export type SignUpResponse = z.infer<typeof signUpResponseSchema>;

/** POST /v1/auth/refresh and POST /v1/auth/sign-out. */
export const refreshTokenRequestSchema = z.object({ refreshToken: z.string().min(1) });
export type RefreshTokenRequest = z.infer<typeof refreshTokenRequestSchema>;

/** POST /v1/auth/resend-verification; the answer never tells whether the account exists. */
export const resendVerificationRequestSchema = z.object({ email: emailSchema });
export type ResendVerificationRequest = z.infer<typeof resendVerificationRequestSchema>;

/** POST /v1/auth/request-password-reset; the answer never tells whether the account exists. */
export const requestPasswordResetRequestSchema = z.object({ email: emailSchema });
export type RequestPasswordResetRequest = z.infer<typeof requestPasswordResetRequestSchema>;

/**
 * GET /v1/auth/reset-password?token=… — the page with the form, opened from the email. The
 * fields of the page and its form default to empty strings: a browser gets a page telling what
 * is wrong, never a 422 in JSON.
 */
export const resetPasswordQuerySchema = z.object({ token: z.string().default('') });
export type ResetPasswordQuery = z.infer<typeof resetPasswordQuerySchema>;

/** POST /v1/auth/reset-password — the HTML form of that page, sent by the browser. */
export const resetPasswordFormSchema = z.object({
  token: z.string().default(''),
  password: z.string().default(''),
  passwordRepeat: z.string().default(''),
});
export type ResetPasswordForm = z.infer<typeof resetPasswordFormSchema>;

/**
 * DELETE /v1/account (task 8.10): the account and everything that is the person's go at once.
 * The password once more, against a tap by mistake or someone else holding the phone: a wrong
 * one is 403 UNICORE_WRONG_PASSWORD, not 401, which the app would take for an expired session.
 */
export const deleteAccountRequestSchema = z.object({ password: z.string().min(1) });
export type DeleteAccountRequest = z.infer<typeof deleteAccountRequestSchema>;

/** GET /v1/auth/verify?token=… — the link from the email. */
export const verifyEmailQuerySchema = z.object({ token: z.string().min(1) });
export type VerifyEmailQuery = z.infer<typeof verifyEmailQuerySchema>;
