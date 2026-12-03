import { emailFromBody } from './rate-limits.js';

describe('emailFromBody', () => {
  it('normalizes the email like the API does', () => {
    expect(emailFromBody({ email: '  Anna@Example.TEST ', password: 'x' })).toBe(
      'anna@example.test',
    );
  });

  it.each([
    ['no body', undefined],
    ['a body that is not an object', 'email=a@example.test'],
    ['no email field', { refreshToken: 'token' }],
    ['an email that is not a string', { email: 42 }],
    ['an empty email', { email: '   ' }],
  ])('gives nothing for %s', (_, body) => {
    expect(emailFromBody(body)).toBeUndefined();
  });
});
