/**
 * delivery types / DTOs.
 */
import type { DeliveryStatus, DoorPaymentMethod, ProofType } from '@bazar/constants';
import type { Id, LatLngDto, MoneyDto, TenantEntity, Translated } from './common.js';
import type { CourierPublicDto } from './courier.js';

/**
 * The courier-side view of an order: one Delivery per Order, holding everything
 * about the trip itself so the orders module stays about goods and money.
 */
export interface DeliveryDto extends TenantEntity {
  orderId: Id;
  /** The order's number and the stall's name, for lists (history); null where the row was read without the order. */
  orderNumber: string | null;
  /** The stall's id, with its name: the courier app labels asks from that counter. */
  storeId: Id | null;
  storeName: Translated | null;
  courierId: Id | null;
  courier: CourierPublicDto | null;
  status: DeliveryStatus;
  pickupPoint: LatLngDto | null;
  pickupAddress: string;
  dropoffPoint: LatLngDto | null;
  dropoffAddress: string;
  distanceMeters: number;
  /** What the courier earns for this trip. */
  payout: MoneyDto;
  assignedAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
  etaAt: string | null;
  proofType: ProofType;
  proofUrl: string | null;
  /** Code the customer reads out on handover, when proofType is CODE. */
  handoverCode: string | null;
  /**
   * What the courier takes from the customer before handing the bag over, and how (`dueAtDoor` in
   * @bazar/constants, as the order stood when this was read); null when nothing is due. Null too
   * where the trip was read without its order.
   */
  dueAtDoor: { amount: MoneyDto; method: DoorPaymentMethod } | null;
  failureReason: string | null;
  /** Couriers who declined or timed out: never offered this order again. */
  attemptCount: number;
}

/** A time-limited offer pushed to one courier. */
export interface DeliveryOfferDto {
  deliveryId: Id;
  orderId: Id;
  orderNumber: string;
  storeName: string;
  pickupAddress: string;
  dropoffAddress: string;
  distanceMeters: number;
  payout: MoneyDto;
  itemCount: number;
  weightGrams: number;
  /** Absolute deadline by the server's clock: for the record, not for counting down. */
  expiresAt: string;
  /**
   * Milliseconds to `expiresAt` by the server's clock when this was sent. A phone's clock may be
   * off by minutes against a 30-second offer: a client reads the deadline as the moment it received
   * this plus `msLeft` (`receiveOffer` in @bazar/storefront), never `expiresAt` against its own clock.
   */
  msLeft: number;
}

export interface AcceptDeliveryDto {
  lat?: number;
  lng?: number;
}

export interface CompleteDeliveryDto {
  /** Photo/signature upload id, or the code the customer gave. */
  proofUrl?: string;
  handoverCode?: string;
  /** Weighed goods: actual quantities bought, which reprices the order. */
  actualItems?: { orderItemId: Id; actualQuantity: number }[];
  lat?: number;
  lng?: number;
}

export interface FailDeliveryDto {
  reason: string;
  photoUrl?: string;
}

export interface DeliveryListQuery {
  courierId?: Id;
  status?: DeliveryStatus;
  cityId?: Id;
  from?: string;
  to?: string;
}
