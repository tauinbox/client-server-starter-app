import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import * as nodemailer from 'nodemailer';
import { Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import * as Handlebars from 'handlebars';
import {
  MAIL_JOB_FORMAT,
  MAIL_QUEUE,
  MAIL_SEND_JOB,
  MailJobData
} from './mail-queue.constants';
import { DEFAULT_LOCALE, normalizeLocale } from '@app/shared/constants';
import type { SupportedLocale } from '@app/shared/constants';
import type {
  BillingNoticeContent,
  CredentialChangeSource
} from '@app/shared/types';
import { mailedLink, type MailedLinkPath } from '@app/shared/utils/mailed-link';
import { RegionService } from '../core/region/region.service';
import { ShutdownWaitService } from '../core/shutdown-wait.service';
import { billingNoticeMessage } from './billing-notice-content';
import { maskEmail } from '@app/shared/utils/email';
import { pemFromBase64 } from '../../common/utils/pem-setting';
import { EMAIL_TEMPLATE_SOURCE } from './email.template';
import {
  CredentialChangeDetails,
  EmailMessage,
  MAIL_APP_NAME,
  MAIL_FOOTER,
  mailMessages,
  ResidenceChange
} from './mail-content';

/**
 * UTC is used rather than a locale-formatted local time: the server does not
 * know the time zone of the reader, and an unlabelled local stamp is worse than
 * an explicit UTC one when the reader must judge whether the change was theirs.
 */
function credentialChangeDetails(ip?: string): CredentialChangeDetails {
  const when = `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;

  return ip ? { when, ip } : { when };
}

/** The domain of an address, also in the `Name <user@domain>` form. */
export function senderDomain(from: string): string {
  const domain = /@([^@\s>]+)>?$/.exec(from.trim())?.[1];

  if (!domain) throw new Error(`SMTP_FROM has no domain: ${from}`);

  return domain;
}

/** Where and in which language a credential change notice is sent. */
export interface CredentialChangeContext {
  locale?: string;
  ip?: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter;
  private readonly clientUrl: string;
  private readonly from: string;
  private readonly useConsole: boolean;
  private readonly template: Handlebars.TemplateDelegate;

  constructor(
    private configService: ConfigService,
    private readonly region: RegionService,
    private readonly shutdownWait: ShutdownWaitService,
    @Optional()
    @InjectQueue(MAIL_QUEUE)
    private readonly queue?: Queue<MailJobData>
  ) {
    const smtpHost = this.configService.get<string>('SMTP_HOST');

    this.clientUrl = this.configService.getOrThrow<string>('CLIENT_URL');
    this.from = this.configService.getOrThrow<string>('SMTP_FROM');
    this.useConsole = !smtpHost;
    this.template = Handlebars.compile(EMAIL_TEMPLATE_SOURCE);

    if (smtpHost) {
      const port = this.configService.getOrThrow<number>('SMTP_PORT');
      const user = this.configService.get<string>('SMTP_USER');
      const pass = this.configService.get<string>('SMTP_PASS');
      // Implicit TLS on 465, or explicit opt-in; otherwise STARTTLS on 587.
      const secure =
        this.configService.get<string>('SMTP_SECURE') === 'true' ||
        port === 465;
      // requireTLS forces STARTTLS so a downgrade (STARTTLS stripping) aborts
      // rather than sending credentials in cleartext. Gated on having auth:
      // an unauthenticated local sink (e.g. Mailpit on 1025) has no credentials
      // to protect and does not advertise STARTTLS, so forcing it there would
      // only break plaintext delivery. Certificate validation stays on
      // (nodemailer default rejectUnauthorized:true) to guard against MITM.
      const requireTLS = !secure && !!(user && pass);

      // The nodemailer default connectionTimeout is 2 min: with blocked egress
      // a send or a health verify holds its socket that long.
      this.transporter = nodemailer.createTransport({
        host: smtpHost,
        port,
        secure,
        requireTLS,
        tls: { minVersion: 'TLSv1.2' },
        auth: { user, pass },
        connectionTimeout: 3000,
        greetingTimeout: 3000,
        socketTimeout: 10000,
        ...this.#dkimOptions()
      });
    } else {
      this.transporter = nodemailer.createTransport({
        jsonTransport: true
      });
    }
  }

  /**
   * The server signs, not the relay: the key stays a secret of the pool, and
   * the relay holds no key file. The signing domain is the domain of
   * SMTP_FROM, so the signature aligns with the From header (DMARC).
   */
  #dkimOptions(): Pick<SMTPTransport.Options, 'dkim'> {
    const keySelector = this.configService.get<string>('SMTP_DKIM_SELECTOR');
    const key = this.configService.get<string>('SMTP_DKIM_PRIVATE_KEY');

    if (!keySelector || !key) return {};

    return {
      dkim: {
        domainName: senderDomain(this.from),
        keySelector,
        privateKey: pemFromBase64(key)
      }
    };
  }

  isSmtpConfigured(): boolean {
    return !this.useConsole;
  }

  async verifySmtp(): Promise<void> {
    await this.transporter.verify();
  }

  async sendEmailVerification(
    email: string,
    rawToken: string,
    locale: string = DEFAULT_LOCALE
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const url = this.#tokenLink('verify-email', rawToken);

    await this.send(email, mailMessages(loc).verification(url), loc);
  }

  async sendPasswordReset(
    email: string,
    rawToken: string,
    locale: string = DEFAULT_LOCALE
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const url = this.#tokenLink('reset-password', rawToken);

    await this.send(email, mailMessages(loc).passwordReset(url), loc);
  }

  async sendEmailChangeConfirmation(
    newEmail: string,
    rawToken: string,
    locale: string = DEFAULT_LOCALE
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const url = this.#tokenLink('confirm-email-change', rawToken);

    await this.send(newEmail, mailMessages(loc).emailChangeConfirm(url), loc);
  }

  #tokenLink(path: MailedLinkPath, token: string): string {
    return mailedLink(this.clientUrl, {
      path,
      token,
      region: this.region.region
    });
  }

  /**
   * Notification sent to the OLD address when an email change is requested.
   * Intentionally contains no clickable action — an attacker who briefly
   * controls the OLD mailbox must not be able to silence the alert. Recovery
   * is via password change (which clears the pending request) and support.
   * The new address is masked to limit disclosure if the OLD mailbox is compromised.
   */
  async sendEmailChangeNotificationOld(
    oldEmail: string,
    newEmail: string,
    locale: string = DEFAULT_LOCALE
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).emailChangeNotifyOld(maskEmail(newEmail));

    await this.send(oldEmail, message, loc);
  }

  async sendEmailChangeCompletedNotification(
    oldEmail: string,
    newEmail: string,
    locale: string = DEFAULT_LOCALE
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).emailChangeCompleted(newEmail);

    await this.send(oldEmail, message, loc);
  }

  /**
   * Notifications below tell the account owner that a credential changed. They
   * are the only signal outside the account, where an intruder can mark the
   * stored notice as read, so they always go to the account address and never
   * to an address supplied by the request.
   */
  async sendPasswordChangedNotification(
    email: string,
    source: CredentialChangeSource,
    {
      locale = DEFAULT_LOCALE,
      ip,
      stillLinked
    }: CredentialChangeContext & { stillLinked?: string[] } = {}
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).passwordChanged(
      source,
      credentialChangeDetails(ip),
      stillLinked
    );

    await this.send(email, message, loc);
  }

  async sendOAuthLinkedNotification(
    email: string,
    provider: string,
    { locale = DEFAULT_LOCALE, ip }: CredentialChangeContext = {}
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).oauthLinked(
      provider,
      credentialChangeDetails(ip)
    );

    await this.send(email, message, loc);
  }

  /** The declared country is a legal record, so its owner sees each change. */
  async sendResidenceChangedNotification(
    email: string,
    {
      previous,
      current,
      locale = DEFAULT_LOCALE,
      ip
    }: ResidenceChange & CredentialChangeContext
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).residenceChanged(
      { previous, current },
      credentialChangeDetails(ip)
    );

    await this.send(email, message, loc);
  }

  async sendOAuthUnlinkedNotification(
    email: string,
    provider: string,
    { locale = DEFAULT_LOCALE, ip }: CredentialChangeContext = {}
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).oauthUnlinked(
      provider,
      credentialChangeDetails(ip)
    );

    await this.send(email, message, loc);
  }

  async sendMfaEnabledNotification(
    email: string,
    locale: string = DEFAULT_LOCALE,
    ip?: string
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).mfaEnabled(credentialChangeDetails(ip));

    await this.send(email, message, loc);
  }

  async sendMfaDisabledNotification(
    email: string,
    locale: string = DEFAULT_LOCALE,
    ip?: string
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).mfaDisabled(credentialChangeDetails(ip));

    await this.send(email, message, loc);
  }

  async sendMfaRecoveryCodesReplacedNotification(
    email: string,
    locale: string = DEFAULT_LOCALE,
    ip?: string
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).mfaRecoveryCodesReplaced(
      credentialChangeDetails(ip)
    );

    await this.send(email, message, loc);
  }

  async sendMfaResetByAdminNotification(
    email: string,
    locale: string = DEFAULT_LOCALE,
    ip?: string
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = mailMessages(loc).mfaResetByAdmin(
      credentialChangeDetails(ip)
    );

    await this.send(email, message, loc);
  }

  /** The mail copy of a stored billing notice. The notice row is the record. */
  async sendUserNotice(
    email: string,
    content: BillingNoticeContent,
    locale: string = DEFAULT_LOCALE
  ): Promise<void> {
    const loc = normalizeLocale(locale);
    const message = billingNoticeMessage(
      loc,
      content,
      `${this.clientUrl}/billing/settings`
    );

    await this.send(email, message, loc);
  }

  private renderHtml(message: EmailMessage, locale: SupportedLocale): string {
    return this.template({
      lang: locale,
      appName: MAIL_APP_NAME,
      subject: message.subject,
      heading: message.heading,
      paragraphs: message.paragraphs,
      button: message.button,
      footer: MAIL_FOOTER[locale]
    });
  }

  /**
   * Sends a rendered payload over SMTP. Throws on failure so the queue worker
   * can retry; the in-process fallback path (no Redis) catches it so delivery
   * stays non-fatal. Public so MailProcessor can call it.
   */
  async deliver(data: MailJobData): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: data.to,
      subject: data.subject,
      html: data.html
    });
  }

  /** Most callers do not wait for the mail, so a shutdown waits for it. */
  private send(
    to: string,
    message: EmailMessage,
    locale: SupportedLocale
  ): Promise<void> {
    const sending = this.dispatch(to, message, locale);

    this.shutdownWait.track(sending);

    return sending;
  }

  private async dispatch(
    to: string,
    message: EmailMessage,
    locale: SupportedLocale
  ): Promise<void> {
    if (this.useConsole) {
      const link = message.button ? `\n  Link: ${message.button.url}` : '';

      this.logger.log(`[MAIL] To: ${to} | ${message.subject}${link}`);
    }

    const data: MailJobData = {
      format: MAIL_JOB_FORMAT,
      to,
      subject: message.subject,
      html: this.renderHtml(message, locale)
    };

    if (this.queue) {
      // Mail is best-effort for every caller (register, password reset,
      // email change): a Redis/BullMQ outage must not fail the user's
      // primary action, matching the non-fatal direct-delivery path below.
      try {
        await this.queue.add(MAIL_SEND_JOB, data, {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: true,
          removeOnFail: 50
        });
      } catch (error) {
        this.logger.error(
          `Failed to enqueue "${message.subject}" to ${maskEmail(to)}`,
          error
        );
      }

      return;
    }

    try {
      await this.deliver(data);
    } catch (error) {
      this.logger.error(
        `Failed to send "${message.subject}" to ${maskEmail(to)}`,
        error
      );
    }
  }
}
