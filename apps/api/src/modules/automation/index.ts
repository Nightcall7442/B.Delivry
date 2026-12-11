/**
 * Automation (the desk's autopilot) module public API. Other modules import ONLY from here.
 */
export {
  AutomationService,
  UNANSWERED_REASON,
  type DeadlineOutcome,
} from './service/automation.service.js';
export { AutomationRepository } from './repository/automation.repository.js';
export { AutomationController } from './controller/automation.controller.js';
export { automationRoutes } from './routes/automation.routes.js';
export {
  evaluateOrder,
  paymentReady,
  DEFAULT_ORDER_CONFIRM_POLICY,
} from './domain/order-policy.js';
export { agreementStats } from './domain/agreement.js';
