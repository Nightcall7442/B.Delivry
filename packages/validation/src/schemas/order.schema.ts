/**
 * Zod schemas: order.
 */
import {
  COUPON_CODE_REGEX,
  FIELD_LIMITS,
  LIMITS,
  ORDER_STATUS,
  PAYMENT_METHOD,
  SUBSTITUTION_ANSWER,
  SUBSTITUTION_POLICY,
  isOverrunPercent,
} from '@bazar/constants';
import { z } from 'zod';
import { latLngSchema } from './geo.schema.js';
import {
  httpUrl,
  idSchema,
  isoDateSchema,
  optionalText,
  queryBoolean,
  reasonSchema,
} from './common.schema.js';
import { phoneSchema } from './phone.schema.js';
import { quantitySchema } from './product.schema.js';

export const orderStatusSchema = z.nativeEnum(ORDER_STATUS);

/** How much heavier weighed goods may come out, in percent of them: one of the choices. */
export const overrunPercentSchema = z.number().int().refine(isOverrunPercent);

export const orderItemInputSchema = z.object({
  productId: idSchema,
  quantity: quantitySchema,
  comment: optionalText(200),
});

export const createOrderSchema = z.object({
  storeId: idSchema,
  addressId: idSchema,
  paymentMethod: z.nativeEnum(PAYMENT_METHOD),
  comment: optionalText(FIELD_LIMITS.COMMENT_MAX_LENGTH),
  /** For the stall, not the courier: how ripe, how big, which cut. */
  vendorComment: optionalText(FIELD_LIMITS.COMMENT_MAX_LENGTH),
  substitutionPolicy: z.nativeEnum(SUBSTITUTION_POLICY).optional(),
  /** How much heavier weighed goods may come out; omit for the default. */
  overrunPercent: overrunPercentSchema.optional(),
  couponCode: z.string().trim().toUpperCase().regex(COUPON_CODE_REGEX).optional(),
  /** ISO time for a scheduled delivery; omit for "as soon as possible". */
  scheduledFor: isoDateSchema.optional(),
  /** Somebody else opens the door (parents, a neighbour): the courier calls them. */
  recipientName: optionalText(80),
  recipientPhone: phoneSchema.optional(),
  /** Omit to take the current cart for that store. */
  items: z.array(orderItemInputSchema).min(1).max(LIMITS.ORDER_MAX_ITEMS).optional(),
});

/** Cross-bazaar: one trip, one order per stall (stalls must be within a bazaar of each other). */
const groupEntrySchema = z.object({
  storeId: idSchema,
  items: z.array(orderItemInputSchema).min(1).max(LIMITS.ORDER_MAX_ITEMS),
});
export const createGroupOrderSchema = createOrderSchema
  .omit({ storeId: true, items: true })
  .extend({ stores: z.array(groupEntrySchema).min(2).max(LIMITS.GROUP_MAX_STALLS) });
export const quoteGroupOrderSchema = z
  .object({
    addressId: idSchema.optional(),
    point: latLngSchema.optional(),
    couponCode: z.string().trim().toUpperCase().regex(COUPON_CODE_REGEX).optional(),
    stores: z.array(groupEntrySchema).min(2).max(LIMITS.GROUP_MAX_STALLS),
    scheduledFor: isoDateSchema.optional(),
  })
  .refine((value) => value.addressId !== undefined || value.point !== undefined, {
    message: 'addressId or point is required',
    path: ['point'],
  });

/** A price check before checkout: by saved address or by a bare map point. */
export const quoteOrderSchema = z
  .object({
    storeId: idSchema,
    addressId: idSchema.optional(),
    point: latLngSchema.optional(),
    couponCode: z.string().trim().toUpperCase().regex(COUPON_CODE_REGEX).optional(),
    items: z.array(orderItemInputSchema).min(1).max(LIMITS.ORDER_MAX_ITEMS).optional(),
    /** The slot the basket is for: the store is judged open or shut at that hour. */
    scheduledFor: isoDateSchema.optional(),
  })
  .refine((value) => value.addressId !== undefined || value.point !== undefined, {
    message: 'addressId or point is required',
    path: ['point'],
  });

export const cancelOrderSchema = z.object({
  reason: reasonSchema,
});

export const changeOrderStatusSchema = z.object({
  status: orderStatusSchema,
  comment: optionalText(FIELD_LIMITS.COMMENT_MAX_LENGTH),
});

/** Weighed goods: what the courier actually bought, which reprices the order. */
export const actualQuantitiesSchema = z.object({
  items: z
    .array(
      z.object({
        orderItemId: idSchema,
        /** What was actually bought; 0 = the stall did not have it, the line leaves the bill. */
        // A number, not coerced: an empty or null field must not quietly take a line off the bill.
        actualQuantity: z.number().min(0).max(LIMITS.LINE_MAX_QUANTITY),
        /** The scale, photographed: what the customer sees next to the weight. */
        photoUrl: httpUrl.optional(),
      }),
    )
    .min(1)
    .max(LIMITS.ORDER_MAX_ITEMS),
});

export const orderListQuerySchema = z.object({
  status: z.union([orderStatusSchema, z.array(orderStatusSchema)]).optional(),
  customerId: idSchema.optional(),
  courierId: idSchema.optional(),
  storeId: idSchema.optional(),
  cityId: idSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  activeOnly: queryBoolean.optional(),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type QuoteOrderInput = z.infer<typeof quoteOrderSchema>;
export type ChangeOrderStatusInput = z.infer<typeof changeOrderStatusSchema>;

/** The customer's (or the desk's) answer to a courier's substitution question. */
export const substitutionAnswerSchema = z.object({
  answer: z.nativeEnum(SUBSTITUTION_ANSWER),
});
