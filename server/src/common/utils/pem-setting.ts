/**
 * A PEM key in an env file is stored as base64, because one line cannot hold
 * the line breaks of the PEM text.
 */
export function pemFromBase64(value: string): string {
  return Buffer.from(value, 'base64').toString('utf-8');
}
