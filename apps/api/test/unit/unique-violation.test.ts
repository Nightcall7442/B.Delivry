/**
 * A unique index refusing a write is an answer («already there»), not a fault.
 */
import { describe, expect, it } from 'vitest';
import { isUniqueViolation } from '../../src/common/errors/index.js';

describe('isUniqueViolation', () => {
  it('is Prisma’s P2002, whatever else the error carries', () => {
    expect(isUniqueViolation({ code: 'P2002', meta: { target: ['orderItemId'] } })).toBe(true);
    expect(
      isUniqueViolation(Object.assign(new Error('Unique constraint'), { code: 'P2002' })),
    ).toBe(true);
  });

  it('is not any other error, nor something that is no error at all', () => {
    expect(isUniqueViolation({ code: 'P2025' })).toBe(false);
    expect(isUniqueViolation(new Error('P2002'))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
    expect(isUniqueViolation('P2002')).toBe(false);
  });
});
