import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { writeErrorLog } from '../logging/error-log';

/**
 * Global exception filter that formats all HTTP and database errors into
 * the standardized `{ success: false, data: null, statusCode, timestamp, path, message, errorCode }` envelope.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: any, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';
    let errorCode = 'INTERNAL_SERVER_ERROR';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();
      message =
        typeof exceptionResponse === 'object' && 'message' in exceptionResponse
          ? (exceptionResponse.message as string | string[])
          : exception.message;
      if (
        typeof exceptionResponse === 'object' &&
        'errorCode' in exceptionResponse &&
        typeof exceptionResponse.errorCode === 'string'
      ) {
        errorCode = exceptionResponse.errorCode;
      } else if (
        typeof exceptionResponse === 'object' &&
        'error' in exceptionResponse &&
        typeof exceptionResponse.error === 'string'
      ) {
        errorCode = exceptionResponse.error;
      } else {
        errorCode = HttpStatus[status] || 'HTTP_ERROR';
      }
    } else if (exception?.name === 'QueryFailedError') {
      const dbError = exception;
      switch (dbError.code) {
        case '23505':
          status = HttpStatus.CONFLICT;
          message = 'A record with this value already exists.';
          errorCode = 'UNIQUE_VIOLATION';
          break;
        case '23502':
          status = HttpStatus.BAD_REQUEST;
          message = `Requirement missing: ${dbError.column} cannot be null.`;
          errorCode = 'NOT_NULL_VIOLATION';
          break;
        case '22P02':
          status = HttpStatus.BAD_REQUEST;
          message =
            'Invalid input format for one or more fields. Check enum values.';
          errorCode = 'INVALID_INPUT_FORMAT';
          break;
        case '23503':
          status = HttpStatus.BAD_REQUEST;
          message = 'Related record not found.';
          errorCode = 'FOREIGN_KEY_VIOLATION';
          break;
        default:
          status = HttpStatus.INTERNAL_SERVER_ERROR;
          message = 'Database operation failed.';
          errorCode = 'DATABASE_ERROR';
      }
    }

    const requestId: string | undefined = request.requestId;
    if (Number(status) >= 500) {
      // Server faults: one searchable JSON line with everything needed to
      // find and reproduce it. The original error stays in the log only.
      writeErrorLog({
        type: 'server_error',
        message:
          exception instanceof Error
            ? exception.message
            : JSON.stringify(message),
        requestId,
        method: request.method,
        // No query string: it can carry tokens.
        path: String(request.originalUrl ?? request.url).split('?')[0],
        status,
        errorCode,
        userId: request.user?.userId,
        organizationId: request.user?.organizationId,
        stack: exception instanceof Error ? exception.stack : undefined,
      });
    } else {
      // Client mistakes (validation, not found, no access) are normal
      // traffic: one short line, no stack.
      this.logger.warn(
        `HTTP ${status} ${errorCode} ${request.method} ${String(request.url).split('?')[0]} [${requestId ?? '-'}]: ${JSON.stringify(message)}`,
      );
    }

    response.status(status).json({
      success: false,
      data: null,
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      message,
      errorCode,
      requestId,
    });
  }
}
