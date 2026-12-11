/**
 * Zod schemas: common.
 */
import { CURRENCY, FIELD_LIMITS, SUPPORTED_LOCALES, SLUG_REGEX } from '@bazar/constants';
import { z } from 'zod';

export const idSchema = z.string().uuid();

export const slugSchema = z.string().min(1).max(96).regex(SLUG_REGEX, 'Invalid slug');

export const localeSchema = z.enum(SUPPORTED_LOCALES);

export const currencySchema = z.nativeEnum(CURRENCY);

/** Money on the wire: an integer count of minor units, never a float. */
export const moneySchema = z.object({
  amount: z.number().int(),
  currency: currencySchema,
});

export const positiveMoneySchema = moneySchema.extend({
  amount: z.number().int().nonnegative(),
});

/** At least one locale must be filled in, or the record is unnameable. */
export const translatedSchema = z
  .record(z.string(), z.string().trim().min(1).max(500))
  .refine((value) => Object.keys(value).length > 0, 'At least one locale is required');

/**
 * A link a person (or another person's phone) will open or load: a web address only.
 * `z.string().url()` also accepts javascript:, data: and file: ones.
 */
export const httpUrl = z
  .string()
  .url()
  .max(500)
  .regex(/^https?:\/\//i, 'Must be an http(s) link');

export const imageSchema = z.object({
  url: httpUrl,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  alt: z.string().max(200).optional(),
});

export const isoDateSchema = z.string().datetime({ offset: true });

/** Why someone cancels, fails, refunds or blocks: kept on the record, so a word at least. */
export const reasonSchema = z
  .string()
  .trim()
  .min(FIELD_LIMITS.REASON_MIN_LENGTH)
  .max(FIELD_LIMITS.REASON_MAX_LENGTH);

export const passwordSchema = z
  .string()
  .min(FIELD_LIMITS.PASSWORD_MIN_LENGTH)
  .max(FIELD_LIMITS.PASSWORD_MAX_LENGTH);

export const emailSchema = z.string().trim().email().max(FIELD_LIMITS.EMAIL_MAX_LENGTH);

/** The id a phone gives itself, so its sessions and push tokens can be told apart. */
export const deviceIdSchema = z.string().trim().max(FIELD_LIMITS.DEVICE_ID_MAX_LENGTH);

/** A phone (or a browser) asking for pushes: the provider's token for it, and what it is. */
export const pushRegistrationSchema = z.object({
  token: z
    .string()
    .trim()
    .min(FIELD_LIMITS.PUSH_TOKEN_MIN_LENGTH)
    .max(FIELD_LIMITS.PUSH_TOKEN_MAX_LENGTH),
  platform: z.enum(['ios', 'android', 'web']),
  deviceId: deviceIdSchema.optional(),
});

/** 0 is Sunday, as `Date#getDay` counts. */
export const weekdaySchema = z.coerce.number().int().min(0).max(6);

/** Minutes since local midnight; 1440 is the midnight that ends the day. */
export const minuteOfDaySchema = z.coerce
  .number()
  .int()
  .min(0)
  .max(24 * 60);

export const percentSchema = z.coerce.number().min(0).max(100);

export const dateRangeSchema = z
  .object({ from: isoDateSchema, to: isoDateSchema })
  .refine((range) => range.from <= range.to, 'from must not be after to');

/** Trims, then treats an empty string as absent: HTML forms post "" for blanks. */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value.length === 0 ? undefined : value))
    .optional();

/**
 * A boolean read from a query string. `z.coerce.boolean()` is `Boolean(value)`, and every
 * non-empty string is truthy: `?availableOnly=false` arrived as true. The words are read as
 * words, and anything else is refused rather than guessed.
 */
export const queryBoolean = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return value;
    switch (value.trim().toLowerCase()) {
      case 'true':
      case '1':
        return true;
      case 'false':
      case '0':
        return false;
      default:
        return value;
    }
  },
  z.boolean({ invalid_type_error: 'Expected true or false' }),
);
