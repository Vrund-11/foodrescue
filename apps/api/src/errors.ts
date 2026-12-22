import { ERROR_CODES, type ErrorCode } from '@foodrescue/contracts';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: ErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function fastifyErrorHandler(
  error: FastifyError | AppError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
        requestId: request.id,
        ...(error.details ? { details: error.details } : {}),
      },
    });
  }

  if (hasZodFastifySchemaValidationErrors(error)) {
    return reply.status(422).send({
      error: {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Request validation failed.',
        requestId: request.id,
        details: {
          issues: error.validation.map((issue) => ({
            path: issue.instancePath,
            message: issue.message,
          })),
        },
      },
    });
  }

  const fastifyErr = error as FastifyError;
  if (fastifyErr.statusCode === 413) {
    return reply.status(413).send({
      error: {
        code: ERROR_CODES.PAYLOAD_TOO_LARGE,
        message: 'Request payload exceeds maximum allowed size.',
        requestId: request.id,
      },
    });
  }

  if (fastifyErr.statusCode === 429) {
    return reply.status(429).send({
      error: {
        code: ERROR_CODES.RATE_LIMITED,
        message: fastifyErr.message || 'Too many requests.',
        requestId: request.id,
      },
    });
  }

  if (fastifyErr.statusCode && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
    return reply.status(fastifyErr.statusCode).send({
      error: {
        code: ERROR_CODES.BAD_REQUEST,
        message: fastifyErr.message || 'Bad request.',
        requestId: request.id,
      },
    });
  }

  request.log.error({ err: error, requestId: request.id }, 'Unhandled server error');
  return reply.status(500).send({
    error: {
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'An unexpected internal error occurred.',
      requestId: request.id,
    },
  });
}
