import { personalDataConsentVersion } from '@unicore/shared';
import { privacyPolicyEdition } from '../src/legal/legal-documents.js';
import { createTestApp, type TestApp } from './app.js';

// ConfigModule reads OPERATOR_* when AppModule is imported, hence vi.hoisted. The name has
// HTML in it: it comes from the environment and must reach the page as text.
vi.hoisted(() => {
  process.env.OPERATOR_NAME = 'Иванов <b>Иван</b> Иванович';
  process.env.OPERATOR_ADDRESS = 'г. Волгоград, ул. Примерная, д. 1';
  process.env.OPERATOR_EMAIL = 'privacy@example.test';
});

const dotted = (date: string) => date.split('-').reverse().join('.');

describe('GET /v1/legal/*', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  async function page(document: 'consent' | 'privacy') {
    const response = await t.http().get(`/v1/legal/${document}`).expect(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    return response.text;
  }

  it('shows the consent with the operator, its edition and a link to the policy, without a token', async () => {
    const html = await page('consent');
    expect(html).toContain('<h1>Согласие на обработку персональных данных</h1>');
    expect(html).toContain(`Редакция от ${dotted(personalDataConsentVersion)}`);
    expect(html).toContain('Иванов &lt;b&gt;Иван&lt;/b&gt; Иванович');
    expect(html).not.toContain('<b>Иван</b>');
    expect(html).toContain('г. Волгоград, ул. Примерная, д. 1');
    expect(html).toContain('privacy@example.test');
    expect(html).toContain(
      '<a href="http://localhost:3000/v1/legal/privacy">http://localhost:3000/v1/legal/privacy</a>',
    );
  });

  it('shows the privacy policy with its edition and a link to the consent', async () => {
    const html = await page('privacy');
    expect(html).toContain('<h1>Политика обработки персональных данных</h1>');
    expect(html).toContain(`Редакция от ${dotted(privacyPolicyEdition)}`);
    expect(html).toContain('privacy@example.test');
    expect(html).toContain('href="http://localhost:3000/v1/legal/consent"');
  });

  it('serves only the two documents', async () => {
    await t.http().get('/v1/legal/terms').expect(404);
  });
});
