/**
 * Auth request/response Zod schemas (reuse @bazar/validation where shared).
 */
export {
  requestOtpSchema,
  verifyOtpSchema,
  loginSchema,
  refreshSchema,
  changePasswordSchema,
  telegramLoginCodeSchema,
} from '@bazar/validation';

import { idSchema, pushRegistrationSchema } from '@bazar/validation';
import { z } from 'zod';

export const sessionParamsSchema = z.object({ sessionId: idSchema });

export const registerPushTokenSchema = pushRegistrationSchema;

export type RegisterPushTokenInput = z.infer<typeof registerPushTokenSchema>;
