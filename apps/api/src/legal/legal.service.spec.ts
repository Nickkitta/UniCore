import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { operatorPlaceholders } from './legal-documents.js';
import { escapeHtml } from './legal-page.js';
import { LegalService } from './legal.service.js';

const service = (env: Partial<Env>) =>
  new LegalService(
    new ConfigService<Env, true>({ PUBLIC_BASE_URL: 'https://api.example.test', ...env }),
  );

describe('LegalService', () => {
  it('shows placeholders while the operator is not set', () => {
    const html = service({}).page('consent');
    for (const placeholder of Object.values(operatorPlaceholders)) {
      expect(html).toContain(escapeHtml(placeholder));
    }
  });

  it('links the documents to each other on the public address', () => {
    expect(service({}).page('consent')).toContain(
      'href="https://api.example.test/v1/legal/privacy"',
    );
    expect(service({}).page('privacy')).toContain(
      'href="https://api.example.test/v1/legal/consent"',
    );
  });

  it('puts the operator into both documents', () => {
    const legal = service({
      OPERATOR_NAME: 'Иванов Иван Иванович',
      OPERATOR_ADDRESS: 'г. Волгоград',
      OPERATOR_EMAIL: 'privacy@example.test',
    });
    for (const document of ['consent', 'privacy'] as const) {
      const html = legal.page(document);
      expect(html).toContain('Иванов Иван Иванович');
      expect(html).toContain('г. Волгоград');
      expect(html).not.toContain(escapeHtml(operatorPlaceholders.name));
    }
  });
});

describe('escapeHtml', () => {
  it('escapes everything that could make markup', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });
});
