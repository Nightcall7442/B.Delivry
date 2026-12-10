/**
 * Automation HTTP controller — thin: validated input → service → response.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { BaseController } from '../../../common/base/base.controller.js';
import { body, query } from '../../../middleware/validation.middleware.js';
import type { UpdatePolicyBody } from '../schemas/index.js';
import type { AutomationService } from '../service/automation.service.js';

export class AutomationController extends BaseController {
  constructor(private readonly service: AutomationService) {
    super();
  }

  policy = async (_request: FastifyRequest, reply: FastifyReply) =>
    this.ok(reply, await this.service.getPolicy());

  updatePolicy = async (request: FastifyRequest, reply: FastifyReply) =>
    this.ok(reply, await this.service.updatePolicy(body<UpdatePolicyBody>(request).orderConfirm));

  stats = async (request: FastifyRequest, reply: FastifyReply) =>
    this.ok(reply, await this.service.stats(query<{ days: number }>(request).days));

  decisions = async (request: FastifyRequest, reply: FastifyReply) =>
    this.ok(
      reply,
      await this.service.decisions(query<{ orderId?: string; limit: number }>(request)),
    );
}
