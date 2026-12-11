/**
 * Automation request schemas. The policy schema doubles as the reader of the stored JSON: a row
 * written before a rule existed comes back with that rule's default, never as a broken policy.
 */
import {
  AUTOMATION,
  AUTOMATION_MODE,
  PAYMENT_METHOD,
  REVIEW_FALLBACK,
  SENSORS,
  SUBSTITUTION_ANSWER,
  SUBSTITUTIONS,
} from '@bazar/constants';
import { idSchema } from '@bazar/validation';
import { z } from 'zod';
import {
  DEFAULT_ORDER_CONFIRM_POLICY as D,
  DEFAULT_SENSORS_POLICY as S,
  DEFAULT_SUBSTITUTIONS_POLICY as Q,
} from '../domain/order-policy.js';

const values = <T extends Record<string, string>>(object: T) =>
  Object.values(object) as [T[keyof T], ...T[keyof T][]];

export const orderConfirmPolicySchema = z.object({
  mode: z.enum(values(AUTOMATION_MODE)).default(D.mode),
  maxTotal: z.number().int().positive().nullable().default(D.maxTotal),
  maxItems: z.number().int().positive().max(500).nullable().default(D.maxItems),
  minDeliveredOrders: z.number().int().min(0).max(100).default(D.minDeliveredOrders),
  maxRecentProblems: z.number().int().min(0).max(100).default(D.maxRecentProblems),
  methods: z
    .array(z.enum(values(PAYMENT_METHOD)))
    .max(Object.keys(PAYMENT_METHOD).length)
    .transform((methods) => [...new Set(methods)])
    .default(D.methods),
  reviewMinutes: z
    .number()
    .int()
    .min(1)
    .max(AUTOMATION.REVIEW_MINUTES_MAX)
    .nullable()
    .default(D.reviewMinutes),
  fallback: z.enum(values(REVIEW_FALLBACK)).default(D.fallback),
});

export const sensorsPolicySchema = z.object({
  hideMissingHours: z
    .number()
    .int()
    .min(1)
    .max(SENSORS.HIDE_HOURS_MAX)
    .nullable()
    .default(S.hideMissingHours),
  scalePhotoMinutes: z
    .number()
    .int()
    .min(5)
    .max(SENSORS.SCALE_PHOTO_MINUTES_MAX)
    .nullable()
    .default(S.scalePhotoMinutes),
  courierLooks: z.boolean().default(S.courierLooks),
});

export const substitutionsPolicySchema = z.object({
  askMinutes: z
    .number()
    .int()
    .min(SUBSTITUTIONS.ASK_MINUTES_MIN)
    .max(SUBSTITUTIONS.ASK_MINUTES_MAX)
    .default(Q.askMinutes),
  unanswered: z.enum(values(SUBSTITUTION_ANSWER)).default(Q.unanswered),
});

/**
 * Any part may come alone, and any rule within a part: what is not sent is kept as it is. The parts
 * are partial here — their defaults are for reading a stored row, and filling a request with them
 * would reset every rule the editor did not send.
 */
export const updatePolicySchema = z
  .object({
    orderConfirm: orderConfirmPolicySchema.partial().optional(),
    sensors: sensorsPolicySchema.partial().optional(),
    substitutions: substitutionsPolicySchema.partial().optional(),
    /**
     * The version the editor was looking at. Sent, a save over anyone else's newer one is refused
     * instead of quietly undoing it (a mode switched off in an incident must stay off).
     */
    version: z.number().int().min(0).optional(),
  })
  .refine(
    (body) =>
      body.orderConfirm !== undefined ||
      body.sensors !== undefined ||
      body.substitutions !== undefined,
    { message: 'Nothing to change' },
  );
export type UpdatePolicyBody = z.infer<typeof updatePolicySchema>;

export const statsQuery = z.object({
  days: z.coerce.number().int().min(1).max(AUTOMATION.STATS_DAYS_MAX).default(7),
});

export const decisionsQuery = z.object({
  orderId: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
