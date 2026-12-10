/** Endpoint functions for /automation — the desk's autopilot: its rules, decisions and record. */
import type {
  AutomationDecisionDto,
  AutomationPolicyDto,
  AutomationStatsDto,
  OrderConfirmPolicy,
} from '@bazar/types';

import type { Http } from '../client.js';

export const automationApi = (http: Http) => ({
  policy: () => http.request<AutomationPolicyDto>('GET', '/automation/policy'),
  /** The whole policy each time: a save is a new version the decisions name. */
  updatePolicy: (orderConfirm: OrderConfirmPolicy) =>
    http.request<AutomationPolicyDto>('PUT', '/automation/policy', { body: { orderConfirm } }),
  /** Agreement with the desk over the last `days`. */
  stats: (days = 7) =>
    http.request<AutomationStatsDto>('GET', '/automation/stats', { query: { days } }),
  /** The latest decisions; the one about an order when `orderId` is given. */
  decisions: (query: { orderId?: string; limit?: number } = {}) =>
    http.request<AutomationDecisionDto[]>('GET', '/automation/decisions', { query: { ...query } }),
});
