/**
 * eskiz SmsProvider adapter (notify.eskiz.uz).
 */
import type { Logger } from '../../../infrastructure/logger/index.js';
import { providerErrors } from '../../../infrastructure/telemetry/metrics.js';
import type { SmsProvider, SmsResult } from '../sms-provider.interface.js';

const BASE = 'https://notify.eskiz.uz/api';
/** Someone is waiting for a login code: a hung gateway must not hang the request. */
const TIMEOUT_MS = 10_000;

/**
 * Eskiz is the common Uzbek SMS gateway. It uses a bearer token that expires,
 * so the token is fetched lazily and refreshed once on a 401 rather than being
 * re-fetched before every message.
 */
export class EskizSmsProvider implements SmsProvider {
  readonly id = 'eskiz';

  private token: string | null = null;

  constructor(
    private readonly credentials: { email: string; password: string; from: string },
    private readonly logger: Logger,
  ) {}

  private async authenticate(): Promise<string | null> {
    try {
      const response = await fetch(`${BASE}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: this.credentials.email,
          password: this.credentials.password,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (!response.ok) {
        providerErrors.labels('eskiz', 'auth').inc();
        this.logger.error({ status: response.status }, 'eskiz refused the login');
        return null;
      }

      const body = (await response.json()) as { data?: { token?: string } };
      this.token = body.data?.token ?? null;
      return this.token;
    } catch (error) {
      providerErrors.labels('eskiz', 'auth').inc();
      this.logger.error({ err: error }, 'eskiz authentication failed');
      return null;
    }
  }

  private async post(
    path: string,
    body: Record<string, string>,
    retry = true,
  ): Promise<Response | null> {
    const token = this.token ?? (await this.authenticate());
    if (token === null) return null;

    const response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: new URLSearchParams(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    // The token expires silently; one refresh and retry covers it.
    if (response.status === 401 && retry) {
      this.token = null;
      return this.post(path, body, false);
    }

    return response;
  }

  async send(to: string, text: string): Promise<SmsResult> {
    try {
      // Eskiz wants the number without the leading plus.
      const response = await this.post('/message/sms/send', {
        mobile_phone: to.replace('+', ''),
        message: text,
        from: this.credentials.from,
      });

      if (response === null) return this.refused('not signed in to eskiz');

      // A refusal explains itself in the body: text not approved, no balance, bad number.
      const body = (await response.json().catch(() => ({}))) as {
        id?: string | number;
        status?: string;
        message?: unknown;
      };
      if (!response.ok || body.status === 'error') {
        const reason = body.message === undefined ? '' : `: ${JSON.stringify(body.message)}`;
        return this.refused(`HTTP ${response.status}${reason}`);
      }
      return { accepted: true, externalId: body.id === undefined ? null : String(body.id) };
    } catch (error) {
      providerErrors.labels('eskiz', 'send').inc();
      this.logger.error({ err: error }, 'eskiz send failed');
      return { accepted: false, externalId: null, failureReason: 'request failed' };
    }
  }

  /** Without the log line a refused login code is invisible: the person just never gets it. */
  private refused(failureReason: string): SmsResult {
    providerErrors.labels('eskiz', 'send').inc();
    this.logger.error({ failureReason }, 'eskiz did not accept the message');
    return { accepted: false, externalId: null, failureReason };
  }

  async deliveryStatus(externalId: string): Promise<'sent' | 'delivered' | 'failed' | 'unknown'> {
    try {
      const token = this.token ?? (await this.authenticate());
      if (token === null) return 'unknown';

      const response = await fetch(`${BASE}/message/sms/status_by_id/${externalId}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) return 'unknown';

      const body = (await response.json()) as { data?: { status?: string } };
      // The top-level status is about the lookup itself; the message's own is under data.
      switch (body.data?.status?.toUpperCase()) {
        case 'DELIVRD':
        case 'DELIVERED':
          return 'delivered';
        case 'REJECTD':
        case 'REJECTED':
        case 'UNDELIV':
        case 'UNDELIVERABLE':
        case 'EXPIRED':
        case 'DELETED':
          return 'failed';
        case undefined:
        case 'UNKNOWN':
          return 'unknown';
        default:
          return 'sent';
      }
    } catch {
      return 'unknown';
    }
  }
}
