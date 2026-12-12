/**
 * A logger for tests that are not about logging.
 */
import { pino } from 'pino';
import type { Logger } from '../../src/infrastructure/logger/index.js';

/** A real pino at level `silent`: every method a service may call exists, and nothing prints. */
export const silentLogger: Logger = pino({ level: 'silent' });
