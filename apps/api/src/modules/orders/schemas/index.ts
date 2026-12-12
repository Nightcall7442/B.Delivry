/**
 * Orders request/response Zod schemas (reuse @bazar/validation where shared).
 */
export {
  actualQuantitiesSchema,
  cancelOrderSchema,
  changeOrderStatusSchema,
  createGroupOrderSchema,
  createOrderSchema,
  orderListQuerySchema,
  quoteGroupOrderSchema,
  orderStatusSchema,
  quoteOrderSchema,
  substitutionAnswerSchema,
} from '@bazar/validation';

import { FIELD_LIMITS, PAYMENT_METHOD, PAYMENT_STATUS } from '@bazar/constants';
import { idSchema, listQuerySchema, orderStatusSchema, queryBoolean } from '@bazar/validation';
import { z } from 'zod';

export const orderIdParamsSchema = z.object({ id: idSchema });
export const orderItemParamsSchema = z.object({ id: idSchema, itemId: idSchema });
export const substitutionAskParamsSchema = z.object({ id: idSchema, askId: idSchema });

export const orderNumberParamsSchema = z.object({
  number: z.string().trim().min(4).max(32),
});

export const ordersListQuerySchema = listQuerySchema.extend({
  status: z.union([orderStatusSchema, z.array(orderStatusSchema)]).optional(),
  customerId: idSchema.optional(),
  courierId: idSchema.optional(),
  storeId: idSchema.optional(),
  cityId: idSchema.optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  // z.coerce.boolean() reads the string "false" as true; queryBoolean reads the word.
  activeOnly: queryBoolean.optional(),
  paymentMethod: z.nativeEnum(PAYMENT_METHOD).optional(),
  paymentStatus: z.nativeEnum(PAYMENT_STATUS).optional(),
});

export const repeatOrderSchema = z.object({
  addressId: idSchema.optional(),
});

/** Courier verbs, so the app does not have to know status names. */
export const courierActionSchema = z.object({
  action: z.enum([
    'arrived_pickup',
    'picking_up',
    'picked_up',
    'in_delivery',
    'arrived',
    'delivered',
    'failed',
  ]),
  comment: z.string().trim().max(FIELD_LIMITS.COMMENT_MAX_LENGTH).optional(),
});

export type OrdersListQuery = z.infer<typeof ordersListQuerySchema>;
export type CourierActionInput = z.infer<typeof courierActionSchema>;
