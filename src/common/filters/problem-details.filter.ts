import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';

/**
 * Every error leaves the API in one shape (RFC 9457 "problem details"):
 * { type, title, status, detail, instance, requestId, errors? }
 * Internal errors never leak stack traces or SQL to the client; they are logged with the request id.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemDetails');

  /** onServerError: also keeps 5xx errors for the dashboard's System page (see ErrorLogService). */
  constructor(private readonly onServerError?: (exception: unknown, req: { id?: string; method: string; path: string }, status: number) => void) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { id?: string }>();

    const { status, detail, errors } = this.describe(exception);
    if (status >= 500) {
      this.logger.error({ err: exception, requestId: req.id, path: req.path }, 'Unhandled error');
      this.onServerError?.(exception, req, status);
    }

    res
      .status(status)
      .type('application/problem+json')
      .json({
        type: `https://httpstatuses.io/${status}`,
        title: titleFor(status),
        status,
        detail,
        instance: req.originalUrl?.split('?')[0],
        requestId: req.id,
        ...(errors ? { errors } : {}),
      });
  }

  private describe(exception: unknown): { status: number; detail: string; errors?: unknown } {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') return { status, detail: body };
      const b = body as { message?: string | string[]; errors?: unknown };
      const detail = Array.isArray(b.message) ? b.message.join('; ') : (b.message ?? exception.message);
      return { status, detail, errors: b.errors };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        return { status: HttpStatus.CONFLICT, detail: 'A record with the same unique value already exists' };
      }
      if (exception.code === 'P2025') {
        return { status: HttpStatus.NOT_FOUND, detail: 'Record not found' };
      }
    }

    // body-parser errors (malformed JSON, payload too large) carry their own status
    const e = exception as { status?: number; type?: string };
    if (e?.type === 'entity.parse.failed') {
      return { status: HttpStatus.BAD_REQUEST, detail: 'Request body is not valid JSON' };
    }
    if (e?.type === 'entity.too.large') {
      return { status: HttpStatus.PAYLOAD_TOO_LARGE, detail: 'Request body is too large' };
    }

    return { status: HttpStatus.INTERNAL_SERVER_ERROR, detail: 'Internal server error' };
  }
}

function titleFor(status: number): string {
  const titles: Record<number, string> = {
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    409: 'Conflict',
    413: 'Payload Too Large',
    422: 'Unprocessable Entity',
    429: 'Too Many Requests',
    500: 'Internal Server Error',
    503: 'Service Unavailable',
  };
  return titles[status] ?? 'Error';
}
