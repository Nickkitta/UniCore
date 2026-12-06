/**
 * The frame of the pages a browser shows for the links from our emails: confirming the address
 * (verify-page.ts) and setting a new password (reset-password-page.ts). One card in the middle,
 * light and dark by the system; nothing is loaded from outside.
 */
export function linkPage({
  title,
  mark,
  content,
}: {
  /** Plain text, put in as is: the callers pass fixed texts. */
  title: string;
  /** ✓ for a success, ! for a problem, nothing for a form. */
  mark?: '✓' | '!';
  /** The HTML under the heading; values from a request must be escaped by the caller. */
  content: string;
}): string {
  const markHtml = mark ? `<div class="mark" aria-hidden="true">${mark}</div>\n  ` : '';
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — UniCore</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f4ff; --card: #ffffff; --text: #1d1838; --muted: #5f5a7a; --accent: #6c4cf1;
    --field: #f6f4ff; --border: #d9d4f2; --error: #c62828; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #14111f; --card: #1f1a33; --text: #f2f0ff; --muted: #b3adcf; --accent: #9b85ff;
      --field: #14111f; --border: #3a3357; --error: #ff8a80; }
  }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; box-sizing: border-box;
    background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 420px; width: 100%; background: var(--card); border-radius: 20px; padding: 32px 24px; text-align: center;
    box-shadow: 0 8px 32px rgb(0 0 0 / 0.08); box-sizing: border-box; }
  .mark { width: 56px; height: 56px; margin: 0 auto 16px; border-radius: 50%; display: grid; place-items: center;
    background: var(--accent); color: #fff; font-size: 28px; font-weight: 700; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  p { margin: 0; color: var(--muted); }
  form { margin-top: 20px; text-align: left; display: grid; gap: 12px; }
  label { display: grid; gap: 4px; font-size: 14px; font-weight: 600; }
  input { font: inherit; color: var(--text); background: var(--field); border: 1px solid var(--border); border-radius: 12px;
    padding: 12px; }
  input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  button { font: inherit; font-weight: 600; color: #fff; background: var(--accent); border: 0; border-radius: 12px; padding: 14px;
    cursor: pointer; }
  .hint { font-size: 14px; }
  .error { color: var(--error); font-weight: 600; }
  .brand { margin-top: 24px; font-weight: 600; color: var(--accent); }
</style>
</head>
<body>
<main>
  ${markHtml}<h1>${title}</h1>
  ${content}
  <p class="brand">UniCore</p>
</main>
</body>
</html>
`;
}
