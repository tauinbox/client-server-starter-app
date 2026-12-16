import { corsOptions } from './cors-options';

const SPA_ORIGIN = 'https://app.example.com';

describe('corsOptions', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env['CORS_ORIGINS'];
    delete process.env['ENVIRONMENT'];
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('a pool whose API has a host of its own', () => {
    it('allows the SPA origin only, with credentials, in production with no CORS_ORIGINS', () => {
      process.env['ENVIRONMENT'] = 'production';
      const result = corsOptions(SPA_ORIGIN) as Record<string, unknown>;

      expect(result['origin']).toEqual([SPA_ORIGIN]);
      expect(result['credentials']).toBe(true);
      expect(result['exposedHeaders']).toEqual(['X-Request-Id']);
    });

    it.each(['https://admin.example.com', SPA_ORIGIN, '*'])(
      'refuses to start with CORS_ORIGINS=%s',
      (origins) => {
        process.env['CORS_ORIGINS'] = origins;
        expect(() => corsOptions(SPA_ORIGIN)).toThrow(
          'CORS_ORIGINS must be unset on a pool whose API has a host of its own'
        );
      }
    );
  });

  describe('CORS_ORIGINS=*', () => {
    it('throws in production', () => {
      process.env['CORS_ORIGINS'] = '*';
      process.env['ENVIRONMENT'] = 'production';
      expect(() => corsOptions(null)).toThrow(
        'CORS_ORIGINS=* is not allowed in production'
      );
    });

    it('allows wildcard in non-production with credentials: false', () => {
      process.env['CORS_ORIGINS'] = '*';
      process.env['ENVIRONMENT'] = 'local';
      const result = corsOptions(null) as Record<string, unknown>;

      expect(result['origin']).toBe('*');
      expect(result['credentials']).toBe(false);
    });
  });

  describe('CORS_ORIGINS with specific origins', () => {
    it('splits comma-separated origins and sets credentials: true', () => {
      process.env['CORS_ORIGINS'] =
        'https://app.example.com,https://admin.example.com';
      const result = corsOptions(null) as Record<string, unknown>;

      expect(result['origin']).toEqual([
        'https://app.example.com',
        'https://admin.example.com'
      ]);
      expect(result['credentials']).toBe(true);
    });
  });

  describe('local environment without CORS_ORIGINS', () => {
    it('returns localhost origins with credentials: true', () => {
      process.env['ENVIRONMENT'] = 'local';
      const result = corsOptions(null) as Record<string, unknown>;

      expect(result['origin']).toEqual([
        'http://localhost:4200',
        'http://localhost:3000'
      ]);
      expect(result['credentials']).toBe(true);
    });
  });

  it.each([
    ['the list of CORS_ORIGINS', { CORS_ORIGINS: 'https://app.example.com' }],
    ['the wildcard', { CORS_ORIGINS: '*', ENVIRONMENT: 'local' }],
    ['the local origins', { ENVIRONMENT: 'local' }]
  ])('exposes X-Request-Id to %s', (_, env: Record<string, string>) => {
    Object.assign(process.env, env);
    const result = corsOptions(null) as Record<string, unknown>;

    expect(result['exposedHeaders']).toEqual(['X-Request-Id']);
  });

  describe('no env vars set', () => {
    it('returns origin: false', () => {
      const result = corsOptions(null) as Record<string, unknown>;

      expect(result['origin']).toBe(false);
    });
  });
});
