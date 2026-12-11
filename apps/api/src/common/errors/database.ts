/**
 * Database errors that are an answer, not a fault.
 */

/**
 * A unique index refused the write (Prisma P2002): the same row was made first — a double tap, a
 * race between two requests. Where that is expected, the caller reads it as «already there».
 */
export const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
