/** Endpoint functions for /automation — the desk's autopilot: its rules, decisions and record. */
import type {
  AutomationDecisionDto,
  AutomationPolicyDto,
  AutomationStatsDto,
  OrderConfirmPolicy,
  SensorsPolicy,
  SubstitutionsPolicy,
} from '@bazar/types';

import type { Http } from '../client.js';

export const automationApi = (http: Http) => ({
  policy: () => http.request<AutomationPolicyDto>('GET', '/automation/policy'),
  /** Any part, whole; what is not sent is kept. Each save is a new version. */
  updatePolicy: (body: {
    orderConfirm?: OrderConfirmPolicy;
    sensors?: SensorsPolicy;
    substitutions?: SubstitutionsPolicy;
    /** The version on screen: a save over someone else's newer rules is refused (409). */
    version?: number;
  }) => http.request<AutomationPolicyDto>('PUT', '/automation/policy', { body }),
  /** Agreement with the desk over the last `days`. */
  stats: (days = 7) =>
    http.request<AutomationStatsDto>('GET', '/automation/stats', { query: { days } }),
  /** The latest decisions; the one about an order when `orderId` is given. */
  decisions: (query: { orderId?: string; limit?: number } = {}) =>
    http.request<AutomationDecisionDto[]>('GET', '/automation/decisions', { query: { ...query } }),
});
