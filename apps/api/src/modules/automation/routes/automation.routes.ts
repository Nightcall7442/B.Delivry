/**
 * /api/v1/automation — the desk's autopilot: its rules, its decisions, how far it can be trusted.
 */
import { PERMISSION } from '@bazar/constants';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../../../middleware/auth.middleware.js';
import { requirePermission } from '../../../middleware/rbac.middleware.js';
import { validate } from '../../../middleware/validation.middleware.js';
import type { AutomationController } from '../controller/automation.controller.js';
import { decisionsQuery, statsQuery, updatePolicySchema } from '../schemas/index.js';

export function automationRoutes(controller: AutomationController) {
  return async (app: FastifyInstance): Promise<void> => {
    app.addHook('preHandler', requireAuth);

    // The desk reads all of it; only those who configure the platform change the rules.
    const desk = requirePermission(PERMISSION.ORDER_READ_ANY);
    app.get('/policy', { preHandler: desk }, controller.policy);
    app.put(
      '/policy',
      {
        preHandler: [
          requirePermission(PERMISSION.SETTINGS_WRITE),
          validate({ body: updatePolicySchema }),
        ],
      },
      controller.updatePolicy,
    );
    app.get('/stats', { preHandler: [desk, validate({ query: statsQuery })] }, controller.stats);
    app.get(
      '/decisions',
      { preHandler: [desk, validate({ query: decisionsQuery })] },
      controller.decisions,
    );
  };
}
