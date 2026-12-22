/** Endpoint functions for /tracking. */
import type { LatLngDto, OrderTrackingDto } from '@bazar/types';

import type { Http } from '../client.js';

export const trackingApi = (http: Http) => ({
  order: (orderId: string) => http.request<OrderTrackingDto>('GET', `/tracking/orders/${orderId}`),
  /** One courier fix over HTTP: for an app in the background, where the socket does not last. */
  push: (fix: LatLngDto & { heading?: number; recordedAt?: string; orderId?: string }) =>
    http.request<void>('POST', '/tracking/location', { body: fix }),
});
