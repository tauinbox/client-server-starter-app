import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { generateKeyPairSync } from 'node:crypto';
import * as nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import { MailService, senderDomain } from './mail.service';
import {
  MAIL_JOB_FORMAT,
  MAIL_QUEUE,
  MAIL_SEND_JOB,
  MailJobData
} from './mail-queue.constants';
import { RegionService } from '../core/region/region.service';

const regionProvider = {
  provide: RegionService,
  useValue: { region: 'ru' } satisfies Pick<RegionService, 'region'>
};

describe('MailService', () => {
  let service: MailService;
  let mockConfigService: { get: jest.Mock };

  beforeEach(async () => {
    mockConfigService = {
      get: jest.fn().mockImplementation((key: string) => {
        const config: Record<string, string> = {
          CLIENT_URL: 'http://localhost:4200',
          SMTP_FROM: 'test@example.com'
        };

        return config[key];
      })
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MailService,
        regionProvider,
        { provide: ConfigService, useValue: mockConfigService }
      ]
    }).compile();

    service = module.get<MailService>(MailService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should use json transport when SMTP_HOST is not set', () => {
    expect(service).toBeDefined();
    // Service was created without SMTP_HOST, so it uses jsonTransport
  });

  it('logs a masked recipient when direct delivery fails', async () => {
    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation();

    jest
      .spyOn(service, 'deliver')
      .mockRejectedValueOnce(new Error('smtp down'));

    await service.sendPasswordReset('alice.private@example.com', 'tok', 'en');

    expect(loggerError).toHaveBeenCalledWith(
      expect.stringContaining('to a***e@example.com'),
      expect.any(Error)
    );
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain(
      'alice.private@example.com'
    );
    loggerError.mockRestore();
  });

  describe('isSmtpConfigured', () => {
    it('should return false when SMTP_HOST is not set', () => {
      expect(service.isSmtpConfigured()).toBe(false);
    });

    it('should return true when SMTP_HOST is set', async () => {
      const smtpConfigService = {
        get: jest.fn().mockImplementation((key: string) => {
          const config: Record<string, string> = {
            SMTP_HOST: 'smtp.example.com',
            SMTP_PORT: '587',
            CLIENT_URL: 'http://localhost:4200',
            SMTP_FROM: 'test@example.com'
          };

          return config[key];
        })
      };
      const smtpModule: TestingModule = await Test.createTestingModule({
        providers: [
          MailService,
          regionProvider,
          { provide: ConfigService, useValue: smtpConfigService }
        ]
      }).compile();
      const smtpService = smtpModule.get<MailService>(MailService);

      expect(smtpService.isSmtpConfigured()).toBe(true);
    });
  });

  describe('SMTP transport TLS configuration', () => {
    let createTransportSpy: jest.SpyInstance;

    const buildWith = async (overrides: Record<string, string>) => {
      const config = {
        get: jest.fn((key: string) => overrides[key])
      };
      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          MailService,
          regionProvider,
          { provide: ConfigService, useValue: config }
        ]
      }).compile();

      moduleRef.get<MailService>(MailService);
    };

    beforeEach(() => {
      createTransportSpy = jest
        .spyOn(nodemailer, 'createTransport')
        .mockReturnValue({} as ReturnType<typeof nodemailer.createTransport>);
    });

    afterEach(() => {
      createTransportSpy.mockRestore();
    });

    it('enforces STARTTLS (secure:false, requireTLS:true) on port 587 with credentials', async () => {
      await buildWith({
        SMTP_HOST: 'smtp.example.com',
        SMTP_PORT: '587',
        SMTP_USER: 'user@example.com',
        SMTP_PASS: 'secret'
      });

      const [options] = createTransportSpy.mock.calls[0] as [
        nodemailer.TransportOptions
      ];

      expect(options).toMatchObject({
        host: 'smtp.example.com',
        port: 587,
        secure: false,
        requireTLS: true,
        tls: { minVersion: 'TLSv1.2' }
      });
    });

    it('does NOT require TLS for an unauthenticated sink (e.g. Mailpit on 1025)', async () => {
      await buildWith({
        SMTP_HOST: 'localhost',
        SMTP_PORT: '1025'
      });

      const [options] = createTransportSpy.mock.calls[0] as [
        nodemailer.TransportOptions
      ];

      expect(options).toMatchObject({
        port: 1025,
        secure: false,
        requireTLS: false
      });
    });

    it('uses implicit TLS (secure:true, no requireTLS) on port 465', async () => {
      await buildWith({
        SMTP_HOST: 'smtp.example.com',
        SMTP_PORT: '465'
      });

      const [options] = createTransportSpy.mock.calls[0] as [
        nodemailer.TransportOptions
      ];

      expect(options).toMatchObject({
        port: 465,
        secure: true,
        requireTLS: false
      });
    });

    it('forces implicit TLS when SMTP_SECURE=true on a non-465 port', async () => {
      await buildWith({
        SMTP_HOST: 'smtp.example.com',
        SMTP_PORT: '587',
        SMTP_SECURE: 'true'
      });

      const [options] = createTransportSpy.mock.calls[0] as [
        nodemailer.TransportOptions
      ];

      expect(options).toMatchObject({
        port: 587,
        secure: true,
        requireTLS: false
      });
    });

    it('bounds connect, greeting and socket idle time instead of the 2 min default', async () => {
      await buildWith({ SMTP_HOST: 'smtp.example.com' });

      const [options] = createTransportSpy.mock.calls[0] as [
        nodemailer.TransportOptions
      ];

      expect(options).toMatchObject({
        connectionTimeout: 3000,
        greetingTimeout: 3000,
        socketTimeout: 10000
      });
    });

    it('uses jsonTransport (console branch) when SMTP_HOST is unset', async () => {
      await buildWith({});

      expect(createTransportSpy).toHaveBeenCalledWith({ jsonTransport: true });
    });

    describe('DKIM signing', () => {
      const { privateKey } = generateKeyPairSync('rsa', {
        modulusLength: 1024,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' }
      });
      const relay = {
        SMTP_HOST: 'mail',
        SMTP_PORT: '587',
        SMTP_FROM: 'Nexus <noreply@notify.example.test>'
      };

      it('signs for the domain of SMTP_FROM when the selector and the key are set', async () => {
        await buildWith({
          ...relay,
          SMTP_DKIM_SELECTOR: 'nexus1',
          SMTP_DKIM_PRIVATE_KEY: Buffer.from(privateKey).toString('base64')
        });

        const [[{ dkim }]] = createTransportSpy.mock.calls as [
          SMTPTransport.Options
        ][];

        expect(dkim).toEqual({
          domainName: 'notify.example.test',
          keySelector: 'nexus1',
          privateKey
        });

        createTransportSpy.mockRestore();
        const signed = await nodemailer
          .createTransport({ streamTransport: true, buffer: true, dkim })
          .sendMail({
            from: relay.SMTP_FROM,
            to: 'reader@example.com',
            subject: 'probe',
            html: '<p>x</p>'
          });

        const { message } = signed;

        expect(
          Buffer.isBuffer(message) ? message.toString('utf8') : ''
        ).toMatch(/^DKIM-Signature: .*d=notify\.example\.test; .*s=nexus1;/ms);
      });

      it('does not sign when the DKIM variables are unset', async () => {
        await buildWith(relay);

        const [[options]] = createTransportSpy.mock.calls as [
          SMTPTransport.Options
        ][];

        expect(options).not.toHaveProperty('dkim');
      });
    });
  });

  describe('senderDomain', () => {
    it('reads the domain of a bare address and of a named address', () => {
      expect(senderDomain('noreply@notify.example.test')).toBe(
        'notify.example.test'
      );
      expect(senderDomain('Nexus <noreply@notify.example.test>')).toBe(
        'notify.example.test'
      );
    });

    it('refuses an address with no domain', () => {
      expect(() => senderDomain('noreply')).toThrow(
        'SMTP_FROM has no domain: noreply'
      );
    });
  });

  describe('sendEmailVerification', () => {
    it('should not throw when sending verification email', async () => {
      await expect(
        service.sendEmailVerification('user@example.com', 'test-token')
      ).resolves.not.toThrow();
    });
  });

  describe('sendPasswordReset', () => {
    it('should not throw when sending password reset email', async () => {
      await expect(
        service.sendPasswordReset('user@example.com', 'test-token')
      ).resolves.not.toThrow();
    });
  });

  describe('credential-change notifications', () => {
    it('should not throw when sending a password-changed notice', async () => {
      await expect(
        service.sendPasswordChangedNotification('user@example.com', 'self', {
          locale: 'en',
          ip: '198.51.100.7'
        })
      ).resolves.not.toThrow();
    });

    it('should not throw when sending a provider-linked notice', async () => {
      await expect(
        service.sendOAuthLinkedNotification('user@example.com', 'google', {
          locale: 'ru'
        })
      ).resolves.not.toThrow();
    });

    it('should not throw when sending a provider-unlinked notice', async () => {
      await expect(
        service.sendOAuthUnlinkedNotification('user@example.com', 'vk', {
          locale: 'en'
        })
      ).resolves.not.toThrow();
    });

    it('should not throw when sending a recovery-codes replaced notice', async () => {
      await expect(
        service.sendMfaRecoveryCodesReplacedNotification(
          'user@example.com',
          'en',
          '198.51.100.7'
        )
      ).resolves.not.toThrow();
    });
  });

  describe('with a queue (Redis configured)', () => {
    let queuedService: MailService;
    const add = jest.fn().mockResolvedValue(undefined);

    beforeEach(async () => {
      add.mockClear();
      const moduleRef: TestingModule = await Test.createTestingModule({
        providers: [
          MailService,
          regionProvider,
          { provide: ConfigService, useValue: mockConfigService },
          { provide: getQueueToken(MAIL_QUEUE), useValue: { add } }
        ]
      }).compile();

      queuedService = moduleRef.get<MailService>(MailService);
    });

    it('resolves without throwing when the queue is unavailable (Redis down)', async () => {
      add.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      await expect(
        queuedService.sendPasswordReset('user@example.com', 'tok-123', 'en')
      ).resolves.toBeUndefined();
      expect(add).toHaveBeenCalledTimes(1);
    });

    it('logs a masked recipient when the enqueue fails', async () => {
      const loggerError = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      add.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      await queuedService.sendPasswordReset(
        'alice.private@example.com',
        'tok-123',
        'en'
      );

      expect(loggerError).toHaveBeenCalledWith(
        expect.stringContaining('to a***e@example.com'),
        expect.any(Error)
      );
      expect(JSON.stringify(loggerError.mock.calls)).not.toContain(
        'alice.private@example.com'
      );
      loggerError.mockRestore();
    });

    it('renders a credential-change notice with the UTC stamp and the IP', async () => {
      await queuedService.sendOAuthLinkedNotification(
        'user@example.com',
        'google',
        { locale: 'en', ip: '198.51.100.7' }
      );

      const [, data] = add.mock.calls[0] as [string, MailJobData];

      expect(data.to).toBe('user@example.com');
      expect(data.subject).toBe(
        'A sign-in provider was linked to your account'
      );
      expect(data.html).toContain('Google');
      expect(data.html).toContain('198.51.100.7');
      expect(data.html).toContain(' UTC');
      // No action link: the notice must not carry a clickable control.
      expect(data.html).not.toContain('<a href');
    });

    it('enqueues a rendered send job instead of delivering inline', async () => {
      await queuedService.sendEmailVerification(
        'user@example.com',
        'tok-123',
        'en'
      );

      expect(add).toHaveBeenCalledTimes(1);
      const [jobName, data] = add.mock.calls[0] as [string, MailJobData];

      expect(jobName).toBe(MAIL_SEND_JOB);
      expect(data.format).toBe(MAIL_JOB_FORMAT);
      expect(data.to).toBe('user@example.com');
      expect(data.subject).toBe('Verify your email address');
      expect(data.html).toContain('tok-123');
    });

    it.each([
      {
        send: (s: MailService) =>
          s.sendEmailVerification('a@example.com', 't1'),
        link: 'http://localhost:4200/verify-email?token=t1&region=ru'
      },
      {
        send: (s: MailService) => s.sendPasswordReset('a@example.com', 't2'),
        link: 'http://localhost:4200/reset-password?token=t2&region=ru'
      },
      {
        send: (s: MailService) =>
          s.sendEmailChangeConfirmation('a@example.com', 't3'),
        link: 'http://localhost:4200/confirm-email-change?token=t3&region=ru'
      }
    ])(
      'mails the link $link with the region of the pool',
      async ({ send, link }) => {
        await send(queuedService);

        const [, data] = add.mock.calls[0] as [string, MailJobData];
        const html = data.html
          .replaceAll('&#x3D;', '=')
          .replaceAll('&amp;', '&');

        expect(html).toContain(`href="${link}"`);
      }
    );
  });
});
