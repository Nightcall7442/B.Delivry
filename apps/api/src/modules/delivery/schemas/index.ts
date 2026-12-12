/**
 * Delivery request/response Zod schemas (reuse @bazar/validation where shared).
 */
import { DELIVERY_STATUS } from '@bazar/constants';
import {
  idSchema,
  isoDateSchema,
  latSchema,
  lngSchema,
  listQuerySchema,
  reasonSchema,
} from '@bazar/validation';
import { z } from 'zod';

export const deliveryIdParamsSchema = z.object({ id: idSchema });

export const deliveryListQuerySchema = listQuerySchema.extend({
  status: z.nativeEnum(DELIVERY_STATUS).optional(),
  courierId: idSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});

/**
 * A photo of the handover or of the empty stall: shown to the customer and the desk, so only a web
 * address (z.string().url() also accepts javascript: and data: ones).
 */
const photoUrl = z
  .string()
  .url()
  .max(500)
  .refine((value) => /^https?:\/\//i.test(value), 'Must be an http(s) address');

/** The courier app sends its position with the action, for the arrival check. */
const point = { lat: latSchema.optional(), lng: lngSchema.optional() };

export const acceptDeliverySchema = z.object(point);

export const completeDeliverySchema = z.object({
  ...point,
  proofUrl: photoUrl.optional(),
  handoverCode: z
    .string()
    .trim()
    .regex(/^\d{4,8}$/)
    .optional(),
});

export const failDeliverySchema = z.object({
  reason: reasonSchema,
  photoUrl: photoUrl.optional(),
});

export const assignDeliverySchema = z.object({ courierId: idSchema });

export const releaseDeliverySchema = z.object({
  reason: reasonSchema,
});

export type DeliveryListQuery = z.infer<typeof deliveryListQuerySchema>;
export type CompleteDeliveryInput = z.infer<typeof completeDeliverySchema>;
