import type { LegalSection, LegalText } from './legal-documents.js';

const escapes: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Every text goes through it: OPERATOR_* come from the environment, not from this file. */
export function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (char) => escapes[char] ?? char);
}

/** Absolute links in the text become links; the rest stays text. */
function withLinks(text: string) {
  return escapeHtml(text).replace(
    /https?:\/\/[^\s<]+[^\s<.,;:]/g,
    (url) => `<a href="${url}">${url}</a>`,
  );
}

const paragraphsOf = (lines: string[] = []) =>
  lines.map((line) => `<p>${withLinks(line)}</p>`).join('');

/** The paragraphs, the list, then the paragraphs after it. */
function section({ heading, paragraphs, items = [], after }: LegalSection) {
  const list = items.length
    ? `<ul>${items.map((item) => `<li>${withLinks(item)}</li>`).join('')}</ul>`
    : '';
  return `<section><h2>${escapeHtml(heading)}</h2>${paragraphsOf(paragraphs)}${list}${paragraphsOf(after)}</section>`;
}

/**
 * The page of a document, without login, like the page of the email link: no user data,
 * nothing loaded from outside. Readable on a phone, in the light and dark theme.
 */
export function legalPage(document: LegalText): string {
  const edition = document.edition.split('-').reverse().join('.');
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(document.title)} — UniCore</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f4ff; --card: #ffffff; --text: #1d1838; --muted: #5f5a7a; --accent: #6c4cf1; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #14111f; --card: #1f1a33; --text: #f2f0ff; --muted: #b3adcf; --accent: #9b85ff; }
  }
  body { margin: 0; padding: 16px; background: var(--bg); color: var(--text);
    font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 720px; margin: 0 auto; background: var(--card); border-radius: 20px; padding: 28px 22px;
    box-shadow: 0 8px 32px rgb(0 0 0 / 0.08); overflow-wrap: anywhere; }
  h1 { font-size: 24px; line-height: 1.3; margin: 0 0 6px; }
  h2 { font-size: 18px; margin: 24px 0 8px; }
  p, li { margin: 0 0 8px; }
  ul { margin: 0 0 8px; padding-left: 22px; }
  a { color: var(--accent); }
  .edition { color: var(--muted); margin-bottom: 18px; }
  .brand { margin-top: 28px; font-weight: 600; color: var(--accent); }
</style>
</head>
<body>
<main>
  <h1>${escapeHtml(document.title)}</h1>
  <p class="edition">Редакция от ${edition}</p>
  ${paragraphsOf(document.intro)}
  ${document.sections.map(section).join('\n  ')}
  <p class="brand">UniCore</p>
</main>
</body>
</html>
`;
}
