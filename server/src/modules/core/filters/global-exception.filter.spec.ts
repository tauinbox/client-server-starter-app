import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  UnauthorizedException
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { QueryFailedError, EntityNotFoundError } from 'typeorm';
import { ERROR_STATUS, ErrorKeys, httpStatusText } from '@app/shared/constants';
import { ApiError } from '../../../common/errors/api-error';
import { GlobalExceptionFilter } from './global-exception.filter';
import { ErrorResponse } from './error-response.interface';

describe('GlobalExceptionFilter', () => {
  let filter: GlobalExceptionFilter;
  let mockHttpAdapter: {
    getRequestUrl: jest.Mock;
    reply: jest.Mock<void, [unknown, ErrorResponse, number]>;
    setHeader: jest.Mock;
  };
  let mockHost: ArgumentsHost;
  let loggerErrorSpy: jest.SpyInstance;
  let loggerWarnSpy: jest.SpyInstance;
  let captureHttp: jest.Mock;

  beforeEach(() => {
    mockHttpAdapter = {
      getRequestUrl: jest.fn().mockReturnValue('/api/v1/test'),
      reply: jest.fn<void, [unknown, ErrorResponse, number]>(),
      setHeader: jest.fn()
    };

    const httpAdapterHost: HttpAdapterHost = {
      // @ts-expect-error testing mock
      httpAdapter: mockHttpAdapter
    };

    captureHttp = jest.fn();
    // @ts-expect-error partial mock: the filter calls only captureHttp
    filter = new GlobalExceptionFilter(httpAdapterHost, { captureHttp });

    const mockRequest = {};
    const mockResponse = {};

    mockHost = {
      switchToHttp: () => ({
        // @ts-expect-error testing mock
        getRequest: () => mockRequest,
        // @ts-expect-error testing mock
        getResponse: () => mockResponse
      })
    };

    loggerErrorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    loggerWarnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function getResponseBody(): ErrorResponse {
    return mockHttpAdapter.reply.mock.calls[0][1];
  }

  function getResponseStatus(): number {
    return mockHttpAdapter.reply.mock.calls[0][2];
  }

  // --- Response shape ---

  it('should always include statusCode, message (string), error, timestamp, and path', () => {
    filter.catch(new Error('test'), mockHost);

    const body = getResponseBody();

    expect(body).toHaveProperty('statusCode');
    expect(body).toHaveProperty('message');
    expect(body).toHaveProperty('error');
    expect(body).toHaveProperty('timestamp');
    expect(body).toHaveProperty('path');
    expect(typeof body.statusCode).toBe('number');
    expect(typeof body.message).toBe('string');
    expect(typeof body.error).toBe('string');
    expect(typeof body.timestamp).toBe('string');
    expect(typeof body.path).toBe('string');
  });

  // --- Error tracking ---

  it('captures a fault with the thrown error', () => {
    const error = new Error('boom');

    filter.catch(error, mockHost);

    expect(captureHttp).toHaveBeenCalledWith(expect.anything(), {
      fault: true,
      status: 500,
      errorKey: ErrorKeys.GENERAL.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
      error
    });
  });

  it('captures a refusal with its status and error key', () => {
    const error = new ApiError(ErrorKeys.GENERAL.RESOURCE_NOT_FOUND, 'Gone');

    filter.catch(error, mockHost);

    expect(captureHttp).toHaveBeenCalledWith(expect.anything(), {
      fault: false,
      status: ERROR_STATUS[ErrorKeys.GENERAL.RESOURCE_NOT_FOUND],
      errorKey: ErrorKeys.GENERAL.RESOURCE_NOT_FOUND,
      message: 'Gone',
      error
    });
  });

  // --- HttpException subtypes ---

  it('should handle NotFoundException', () => {
    filter.catch(new NotFoundException('User not found'), mockHost);

    expect(getResponseStatus()).toBe(404);
    const body = getResponseBody();

    expect(body.statusCode).toBe(404);
    expect(body.message).toBe('User not found');
    expect(body.error).toBe('Not Found');
  });

  it('should handle BadRequestException', () => {
    filter.catch(new BadRequestException('Invalid input'), mockHost);

    expect(getResponseStatus()).toBe(400);
    const body = getResponseBody();

    expect(body.statusCode).toBe(400);
    expect(body.message).toBe('Invalid input');
    expect(body.error).toBe('Bad Request');
  });

  it('should handle UnauthorizedException', () => {
    filter.catch(new UnauthorizedException(), mockHost);

    expect(getResponseStatus()).toBe(401);
    const body = getResponseBody();

    expect(body.statusCode).toBe(401);
    expect(body.message).toBe('Unauthorized');
    expect(body.error).toBe('Unauthorized');
  });

  it('should handle ConflictException', () => {
    filter.catch(new ConflictException('Already exists'), mockHost);

    expect(getResponseStatus()).toBe(409);
    const body = getResponseBody();

    expect(body.statusCode).toBe(409);
    expect(body.message).toBe('Already exists');
    expect(body.error).toBe('Conflict');
  });

  it('should handle ForbiddenException', () => {
    filter.catch(new ForbiddenException(), mockHost);

    expect(getResponseStatus()).toBe(403);
    const body = getResponseBody();

    expect(body.statusCode).toBe(403);
    expect(body.message).toBe('Forbidden');
    expect(body.error).toBe('Forbidden');
  });

  // --- Lockout envelope ---

  it('should forward lockedUntil and retryAfter on a 423', () => {
    const lockedUntil = new Date(Date.now() + 600000).toISOString();

    filter.catch(
      new HttpException(
        {
          message: 'Account is temporarily locked',
          errorKey: ErrorKeys.AUTH.ACCOUNT_LOCKED,
          lockedUntil,
          retryAfter: 600
        },
        HttpStatus.LOCKED
      ),
      mockHost
    );

    expect(getResponseStatus()).toBe(423);
    const body = getResponseBody();

    expect(body.error).toBe('Locked');
    expect(body.lockedUntil).toBe(lockedUntil);
    expect(body.retryAfter).toBe(600);
  });

  it('should set the Retry-After header from retryAfter', () => {
    filter.catch(
      new HttpException(
        { message: 'Locked', retryAfter: 42 },
        HttpStatus.LOCKED
      ),
      mockHost
    );

    expect(mockHttpAdapter.setHeader).toHaveBeenCalledWith(
      expect.anything(),
      'Retry-After',
      '42'
    );
  });

  it('should not set the Retry-After header when no delay is carried', () => {
    filter.catch(new NotFoundException('User not found'), mockHost);

    expect(mockHttpAdapter.setHeader).not.toHaveBeenCalled();
  });

  it('should ignore a non-numeric retryAfter and a non-string lockedUntil', () => {
    filter.catch(
      new HttpException(
        { message: 'Locked', retryAfter: 'soon', lockedUntil: 12345 },
        HttpStatus.LOCKED
      ),
      mockHost
    );

    const body = getResponseBody();

    expect(body.retryAfter).toBeUndefined();
    expect(body.lockedUntil).toBeUndefined();
    expect(mockHttpAdapter.setHeader).not.toHaveBeenCalled();
  });

  it.each([...new Set(Object.values(ERROR_STATUS))].filter((s) => s !== 500))(
    'names the status %d of the error key table, not the fallback',
    (status) => {
      expect(httpStatusText(status)).not.toBe(httpStatusText(500));
    }
  );

  // --- WWW-Authenticate (RFC 9110 15.5.2) ---

  it('sends a Bearer challenge with every 401', () => {
    filter.catch(new UnauthorizedException(), mockHost);

    expect(mockHttpAdapter.setHeader).toHaveBeenCalledWith(
      expect.anything(),
      'WWW-Authenticate',
      'Bearer'
    );
  });

  it('names a refused token in the challenge (RFC 6750 3.1)', () => {
    filter.catch(
      new ApiError(ErrorKeys.AUTH.TOKEN_REVOKED, 'Token has been revoked'),
      mockHost
    );

    expect(mockHttpAdapter.setHeader).toHaveBeenCalledWith(
      expect.anything(),
      'WWW-Authenticate',
      'Bearer error="invalid_token"'
    );
  });

  it('sends no challenge with a status other than 401', () => {
    filter.catch(new ForbiddenException(), mockHost);

    expect(mockHttpAdapter.setHeader).not.toHaveBeenCalledWith(
      expect.anything(),
      'WWW-Authenticate',
      expect.anything()
    );
  });

  it('answers an ApiError with the status of its key', () => {
    filter.catch(
      new ApiError(ErrorKeys.FEATURE_FLAGS.VERSION_CONFLICT, 'stale'),
      mockHost
    );

    expect(getResponseStatus()).toBe(412);
    expect(getResponseBody()).toMatchObject({
      statusCode: 412,
      error: 'Precondition Failed',
      errorKey: ErrorKeys.FEATURE_FLAGS.VERSION_CONFLICT
    });
  });

  // --- Validation errors ---

  it('should handle ValidationPipe errors (message array)', () => {
    const exception = new BadRequestException({
      statusCode: 400,
      message: ['email must be an email', 'name should not be empty'],
      error: 'Bad Request'
    });

    filter.catch(exception, mockHost);

    expect(getResponseStatus()).toBe(400);
    const body = getResponseBody();

    expect(body.statusCode).toBe(400);
    expect(body.message).toBe(
      'email must be an email. name should not be empty'
    );
    expect(body.errors).toEqual([
      'email must be an email',
      'name should not be empty'
    ]);
    expect(body.error).toBe('Bad Request');
  });

  // --- QueryFailedError ---

  it('should handle QueryFailedError with PG 23505 (unique_violation)', () => {
    const error = createQueryFailedError('23505');

    filter.catch(error, mockHost);

    expect(getResponseStatus()).toBe(409);
    const body = getResponseBody();

    expect(body.message).toBe('A record with this value already exists');
    expect(body.error).toBe('Conflict');
  });

  it('should handle QueryFailedError with PG 23503 (foreign_key_violation)', () => {
    const error = createQueryFailedError('23503');

    filter.catch(error, mockHost);

    expect(getResponseStatus()).toBe(409);
    const body = getResponseBody();

    expect(body.message).toBe('Cannot complete operation due to related data');
  });

  it('should handle QueryFailedError with PG 23502 (not_null_violation)', () => {
    const error = createQueryFailedError('23502');

    filter.catch(error, mockHost);

    expect(getResponseStatus()).toBe(422);
    const body = getResponseBody();

    expect(body.message).toBe('A required field is missing');
  });

  it.each([
    ['22P02', 'invalid_text_representation'],
    ['22021', 'character_not_in_repertoire'],
    ['22P05', 'untranslatable_character']
  ])('should handle QueryFailedError with PG %s (%s)', (code) => {
    filter.catch(createQueryFailedError(code), mockHost);

    expect(getResponseStatus()).toBe(400);
    expect(getResponseBody()).toMatchObject({
      message: 'Invalid input format',
      errorKey: ErrorKeys.DB.INVALID_INPUT
    });
  });

  it('should handle QueryFailedError with unknown PG code as 500', () => {
    const error = createQueryFailedError('99999');

    filter.catch(error, mockHost);

    expect(getResponseStatus()).toBe(500);
    const body = getResponseBody();

    expect(body.message).toBe('Internal server error');
  });

  // --- EntityNotFoundError ---

  it('should handle EntityNotFoundError as 404', () => {
    const error = new EntityNotFoundError('User', { id: 1 });

    filter.catch(error, mockHost);

    expect(getResponseStatus()).toBe(404);
    const body = getResponseBody();

    expect(body.message).toBe('The requested resource was not found');
    expect(body.error).toBe('Not Found');
  });

  // --- Unknown errors ---

  it('should handle unknown Error as 500 without leaking details', () => {
    filter.catch(new Error('database connection lost'), mockHost);

    expect(getResponseStatus()).toBe(500);
    const body = getResponseBody();

    expect(body.statusCode).toBe(500);
    expect(body.message).toBe('Internal server error');
    expect(body.message).not.toContain('database');
  });

  it('should answer an exposed body-parser 4xx with its status and message', () => {
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
      statusCode: 413,
      expose: true,
      type: 'entity.too.large'
    });

    filter.catch(tooLarge, mockHost);

    expect(getResponseStatus()).toBe(413);
    expect(getResponseBody()).toMatchObject({
      statusCode: 413,
      message: 'request entity too large',
      error: 'Content Too Large'
    });
    expect(getResponseBody().errorKey).toBeUndefined();
    expect(loggerErrorSpy).not.toHaveBeenCalled();
  });

  it('should keep a 4xx error that is not exposed, and any 5xx, as 500', () => {
    for (const extra of [
      { status: 400, expose: false },
      { status: 503, expose: true }
    ]) {
      mockHttpAdapter.reply.mockClear();
      filter.catch(
        Object.assign(new Error('internal detail'), extra),
        mockHost
      );

      expect(getResponseStatus()).toBe(500);
      expect(getResponseBody().message).toBe('Internal server error');
    }
  });

  it('should handle non-Error thrown value as 500', () => {
    filter.catch('unexpected string error', mockHost);

    expect(getResponseStatus()).toBe(500);
    const body = getResponseBody();

    expect(body.statusCode).toBe(500);
    expect(body.message).toBe('Internal server error');
  });

  // --- Logging ---

  it('should log 5xx errors with logger.error', () => {
    const error = new Error('something broke');

    filter.catch(error, mockHost);

    expect(loggerErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('500'),
      error
    );
    expect(loggerWarnSpy).not.toHaveBeenCalled();
  });

  it('captures the error before it logs it, so the log hook skips it', () => {
    filter.catch(new Error('something broke'), mockHost);

    const [captureOrder] = captureHttp.mock.invocationCallOrder;
    const [logOrder] = loggerErrorSpy.mock.invocationCallOrder;

    expect(captureOrder).toBeLessThan(logOrder);
  });

  it('should log 4xx errors with logger.warn', () => {
    filter.catch(new NotFoundException('Not found'), mockHost);

    expect(loggerWarnSpy).toHaveBeenCalledWith(expect.stringContaining('404'));
    expect(loggerErrorSpy).not.toHaveBeenCalled();
  });

  it('redacts the credential query values in the logged path only', () => {
    const url = '/api/v1/auth/google/callback?code=OAUTHCODE&state=OAUTHSTATE';

    mockHttpAdapter.getRequestUrl.mockReturnValue(url);

    filter.catch(new NotFoundException('Not found'), mockHost);

    const [logged] = loggerWarnSpy.mock.calls[0] as [string];

    expect(logged).toContain('code=REDACTED&state=REDACTED');
    expect(logged).not.toContain('OAUTHCODE');
    expect(logged).not.toContain('OAUTHSTATE');
    expect(mockHttpAdapter.reply).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ path: url }),
      404
    );
  });
});

function createQueryFailedError(pgCode: string): QueryFailedError {
  const driverError = new Error('query failed') as Error & { code: string };

  driverError.code = pgCode;

  return new QueryFailedError('SELECT 1', [], driverError);
}
