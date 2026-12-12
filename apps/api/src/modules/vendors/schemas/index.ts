/**
 * Vendors request/response Zod schemas (reuse @bazar/validation where shared).
 */
import {
  emailSchema,
  idSchema,
  isoDateSchema,
  listQuerySchema,
  percentSchema,
  phoneSchema,
} from '@bazar/validation';
import { z } from 'zod';

const legalType = z.enum(['INDIVIDUAL_ENTREPRENEUR', 'LLC', 'UNREGISTERED']);
const vendorStatus = z.enum(['PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED']);

export const vendorIdParamsSchema = z.object({ id: idSchema });

export const vendorsListQuerySchema = listQuerySchema.extend({
  status: vendorStatus.optional(),
  legalType: legalType.optional(),
});

export const registerVendorSchema = z.object({
  /** The desk registering someone else; an applicant leaves it out. */
  userId: idSchema.optional(),
  legalType,
  legalName: z.string().trim().min(2).max(200),
  displayName: z.string().trim().min(2).max(120),
  /** STIR: 9 digits in Uzbekistan. */
  taxId: z
    .string()
    .trim()
    .regex(/^\d{9}$/)
    .optional(),
  phone: phoneSchema,
  email: emailSchema.optional(),
  bankAccount: z.string().trim().max(64).optional(),
});

export const updateVendorSchema = z.object({
  legalName: z.string().trim().min(2).max(200).optional(),
  displayName: z.string().trim().min(2).max(120).optional(),
  phone: phoneSchema.optional(),
  email: emailSchema.optional(),
  bankAccount: z.string().trim().max(64).optional(),
});

export const setVendorStatusSchema = z.object({ status: vendorStatus });

export const setCommissionSchema = z.object({
  commissionPercent: percentSchema.nullable(),
});

export const payoutQuerySchema = z.object({ since: isoDateSchema.optional() });

export type VendorsListQuery = z.infer<typeof vendorsListQuerySchema>;
