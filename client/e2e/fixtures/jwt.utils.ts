import { mockId } from './ids';

function base64url(obj: Record<string, unknown>): string {
  return btoa(JSON.stringify(obj))
    .replaceAll('=', '')
    .replaceAll('+', '-')
    .replaceAll('/', '_');
}

export function createValidJwt(): string {
  const header = base64url({ alg: 'HS256', typ: 'JWT' });
  const payload = base64url({ sub: mockId('user-1'), exp: 4102444800 });

  return `${header}.${payload}.mock-signature`;
}
