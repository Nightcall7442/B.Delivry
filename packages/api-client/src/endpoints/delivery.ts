/** Endpoint functions for /delivery — the courier driving a trip forward. */
import type {
  AcceptDeliveryDto,
  CompleteDeliveryDto,
  DeliveryDto,
  DeliveryListQuery,
  DeliveryOfferDto,
  FailDeliveryDto,
} from '@bazar/types';

import type { Http } from '../client.js';
import type { Paginated } from '../types.js';

export const deliveryApi = (http: Http) => ({
  list: (query: DeliveryListQuery & { page?: number; pageSize?: number } = {}) =>
    http.paginated<DeliveryDto>('/delivery', { ...query }),
  active: () => http.request<DeliveryDto[]>('GET', '/delivery/active'),
  /** Offers still open to this courier: what the socket pushes, for an app that missed the push. */
  offers: () => http.request<DeliveryOfferDto[]>('GET', '/delivery/offers'),
  get: (id: string) => http.request<DeliveryDto>('GET', `/delivery/${id}`),
  accept: (id: string, body: AcceptDeliveryDto = {}) =>
    http.request<DeliveryDto>('POST', `/delivery/${id}/accept`, { body }),
  decline: (id: string) => http.request<void>('POST', `/delivery/${id}/decline`),
  arrivedPickup: (id: string) =>
    http.request<DeliveryDto>('POST', `/delivery/${id}/arrived-pickup`),
  pickedUp: (id: string) => http.request<DeliveryDto>('POST', `/delivery/${id}/picked-up`),
  arrivedDropoff: (id: string) =>
    http.request<DeliveryDto>('POST', `/delivery/${id}/arrived-dropoff`),
  complete: (id: string, body: CompleteDeliveryDto = {}) =>
    http.request<DeliveryDto>('POST', `/delivery/${id}/complete`, { body }),
  fail: (id: string, body: FailDeliveryDto) =>
    http.request<DeliveryDto>('POST', `/delivery/${id}/fail`, { body }),
  /** Dispatcher overrides. */
  assign: (id: string, courierId: string) =>
    http.request<DeliveryDto>('POST', `/delivery/${id}/assign`, { body: { courierId } }),
  restartSearch: (id: string) => http.request<void>('POST', `/delivery/${id}/search`),
  /** The handover the courier could not mark (app down at the door): booked as if they had. */
  completeByDesk: (id: string) =>
    http.request<DeliveryDto>('POST', `/delivery/${id}/complete-by-desk`),
  release: (id: string, reason: string) =>
    http.request<void>('POST', `/delivery/${id}/release`, { body: { reason } }),
});

export type DeliveryPage = Paginated<DeliveryDto>;
