import type { Express } from 'express';
import authRouter from './auth.middleware';
import usersRouter from './users.middleware';
import oauthRouter from './oauth.middleware';
import mfaRouter from './mfa.middleware';
import sessionsRouter from './sessions.middleware';
import rolesRouter from './roles.middleware';
import rbacRouter from './rbac.middleware';
import healthRouter from '../routes/health';
import configRouter from '../routes/config';
import notificationsRouter from './notifications.middleware';
import regionsAdminRouter from './regions.middleware';
import auditAdminRouter from './audit.middleware';
import errorLogAdminRouter from './error-log.middleware';
import clientErrorLogRouter from './client-error-log.middleware';
import {
  featureFlagsAdminRouter,
  featureFlagsRouter
} from './feature-flags.middleware';
import billingWebhooksRouter, {
  billingAdminRouter,
  billingRouter
} from './billing.middleware';

export function registerRoutes(app: Express): void {
  app.use('/api/health', healthRouter);
  app.use('/api/v1/config', configRouter);
  app.use('/api/v1/auth/oauth', oauthRouter);
  app.use('/api/v1/auth/mfa', mfaRouter);
  app.use('/api/v1/auth/sessions', sessionsRouter);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/users', usersRouter);
  app.use('/api/v1/roles', rolesRouter);
  app.use('/api/v1/rbac', rbacRouter);
  app.use('/api/v1/notifications', notificationsRouter);
  app.use('/api/v1/admin/regions', regionsAdminRouter);
  app.use('/api/v1/admin/audit-logs', auditAdminRouter);
  app.use('/api/v1/admin/error-logs', errorLogAdminRouter);
  app.use('/api/v1/error-logs', clientErrorLogRouter);
  app.use('/api/v1/admin/feature-flags', featureFlagsAdminRouter);
  app.use('/api/v1/feature-flags', featureFlagsRouter);
  app.use('/api/v1/admin/billing', billingAdminRouter);
  app.use('/api/v1/billing/webhooks', billingWebhooksRouter);
  app.use('/api/v1/billing', billingRouter);
}
