import type { Server } from 'node:http';
import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { ShutdownWaitService } from './shutdown-wait.service';

const DRAIN_KEEP_ALIVE_MS = 1;

/**
 * Closes the HTTP server when the shutdown starts, inside the shutdown wait.
 * Nest closes it only after the wait, so the work that a running request
 * starts at its end would meet closed data sources.
 */
@Injectable()
export class HttpDrainService implements OnApplicationBootstrap {
  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly shutdownWait: ShutdownWaitService
  ) {}

  onApplicationBootstrap(): void {
    this.shutdownWait.stopping$.subscribe(() => this.#drain());
  }

  #drain(): void {
    const server = this.adapterHost.httpAdapter?.getHttpServer() as
      Server | undefined;

    if (!server?.listening) return;

    // A client that keeps its connection open must not hold the wait.
    server.keepAliveTimeout = DRAIN_KEEP_ALIVE_MS;

    const { promise: closed, resolve } = Promise.withResolvers<void>();

    server.close(() => resolve());
    this.shutdownWait.track(closed);
  }
}
