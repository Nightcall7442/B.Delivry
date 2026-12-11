import { describe, expect, it } from 'vitest';
import { ApiError, isApiError, isNetworkError } from './errors.js';

describe('isNetworkError', () => {
  it('is the request that never got an answer', () => {
    expect(isNetworkError(ApiError.network(new TypeError('Failed to fetch')))).toBe(true);
    expect(isNetworkError(new ApiError(0, { code: 'X', message: 'aborted' }))).toBe(true);
  });

  it('is not a refusal, a server fault or a foreign error', () => {
    expect(isNetworkError(new ApiError(409, { code: 'CONFLICT', message: 'x' }))).toBe(false);
    expect(isNetworkError(ApiError.malformed(502))).toBe(false);
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isApiError(ApiError.network(null))).toBe(true);
  });
});
