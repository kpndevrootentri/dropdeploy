import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { AppError, ServiceUnavailableError } from '@/lib/errors';
import { createLogger } from '@/lib/logger';

const log = createLogger('api');

// Prisma could not start a transaction in time (P2028) or get a pool connection (P2024): load, not a bug.
const PRISMA_BUSY_CODES = new Set(['P2028', 'P2024']);

/**
 * Central API error handler. Returns appropriate status and body.
 */
export function handleApiError(error: unknown): NextResponse<unknown> {
  const prismaCode = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof prismaCode === 'string' && PRISMA_BUSY_CODES.has(prismaCode)) {
    log.warn('Database busy', { code: prismaCode });
    error = new ServiceUnavailableError();
  }

  if (error instanceof AppError) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      { status: error.statusCode }
    );
  }

  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: error.issues[0]?.message ?? 'Validation failed',
          details: error.issues,
        },
      },
      { status: 400 }
    );
  }

  log.error('Unhandled API error', { error: error instanceof Error ? error.message : String(error) });
  return NextResponse.json(
    {
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
      },
    },
    { status: 500 }
  );
}
