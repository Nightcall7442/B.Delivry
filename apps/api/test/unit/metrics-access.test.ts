/** The metrics page: open to a developer, a token's holder only once there is one, gone in production. */
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { Container } from '../../src/app/container.js';
import type { Env } from '../../src/config/env.schema.js';
import { buildObservabilityConfig } from '../../src/config/observability.config.js';
import { healthRoutes } from '../../src/routes/health.routes.js';

async function read(env: Partial<Env>, authorization?: string): Promise<number> {
  const app = Fastify();
  const observability = buildObservabilityConfig({
    PROMETHEUS_METRICS_PATH: '/metrics',
    ...env,
  } as Env);
  const container = { config: { observability, notifications: { sms: { provider: 'eskiz' } } } };
  await app.register(healthRoutes(container as unknown as Container));
  const headers = authorization === undefined ? {} : { authorization };
  const { statusCode } = await app.inject({ url: '/metrics', headers });
  await app.close();
  return statusCode;
}

describe('GET /metrics', () => {
  it('is open outside production', async () => {
    expect(await read({ NODE_ENV: 'development' })).toBe(200);
  });

  it('does not exist in production without a token', async () => {
    expect(await read({ NODE_ENV: 'production' })).toBe(404);
    expect(await read({ NODE_ENV: 'production', METRICS_TOKEN: ' ' }, 'Bearer ')).toBe(404);
  });

  it('opens to the token and to nothing else', async () => {
    const env = { NODE_ENV: 'production', METRICS_TOKEN: 'secret' } as const;
    expect(await read(env, 'Bearer secret')).toBe(200);
    expect(await read(env, 'Bearer secreT')).toBe(401);
    expect(await read(env)).toBe(401);
  });
});
