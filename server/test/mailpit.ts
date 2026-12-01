import { waitUntil } from './eventually';

const MAILPIT_URL = process.env['MAILPIT_URL'] || 'http://localhost:8025';

interface MailpitMessage {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

async function mailpit<T>(path: string): Promise<T | null> {
  try {
    const response = await fetch(`${MAILPIT_URL}/api/v1${path}`);

    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    // Mailpit may not accept connections on the first polls.
    return null;
  }
}

/**
 * Waits for one mail to an address, optionally for one subject only, and
 * answers its HTML. The suites share one Mailpit and run beside each other, so
 * a suite selects its mail by an address of its own and deletes nothing.
 */
export function waitForMailHtml(to: string, subject?: string): Promise<string> {
  const query = encodeURIComponent(`to:"${to}"`);

  return waitUntil(
    `a mail${subject ? ` "${subject}"` : ''} to ${to}`,
    async () => {
      const list = await mailpit<{ messages: MailpitMessage[] }>(
        `/search?query=${query}`
      );
      const hit = list?.messages.find(
        (message) =>
          message.To.some(({ Address }) => Address === to) &&
          (subject === undefined || message.Subject === subject)
      );
      const full =
        hit && (await mailpit<{ HTML: string }>(`/message/${hit.ID}`));

      return full?.HTML ?? null;
    },
    { timeoutMs: 20000, intervalMs: 500 }
  );
}

/** The link of the button of a mail, as the mail client opens it. */
export function mailLink(html: string): URL {
  const href = /<a href="([^"]+)"/.exec(html)?.[1];

  if (!href) throw new Error('the mail has no link');

  // Handlebars escapes these two characters of a URL.
  return new URL(href.replaceAll(/&#x3d;/gi, '=').replaceAll('&amp;', '&'));
}
