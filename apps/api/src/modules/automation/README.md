# automation

The desk's autopilot for new orders: which orders confirm themselves, how long a person has for the
rest, and how far the machine can be trusted.

- `domain/order-policy.ts` — the rules as a pure function (`evaluateOrder`): facts + policy → verdict
  (`confirm` / `review`) with every reason and the number behind it. Money is not a rule: every
  method is collected after the order is confirmed (online once the goods leave the stall, balance
  at pickup, cash and card at the door, invoice on credit), so no order waits for it. The `wait`
  verdict and the `awaiting_payment` reason are kept only because decisions written before still
  hold them; the statistics count such rows but leave them out of the coverage and the reasons.
- `domain/agreement.ts` — the machine's verdicts beside what a person did with the same orders:
  coverage, precision (false confirms are the costly mistake), needless reviews, answer time, and
  whether the rules are ready for live.
- `service/automation.service.ts` — decides an order once, at placement (inside
  `OrdersService.create`); writes the decision; starts the desk's clock
  (`jobs/workers/order-review-deadline.job.ts`); records a person's call (read off the status
  changes in `events/handlers/automation.handler.ts`).
  - The deadline is `reviewMinutes` from placement — but an order for a later slot has until
    `AUTOMATION.SCHEDULED_REVIEW_LEAD_MINUTES` before the slot, if that is later (`reviewDueAt`): a
    night order for the morning is not escalated or cancelled at night.
  - The deadline is written to the table even when the queue is down, and a deadline run reads it
    back from there — a job that fires early or carries a replaced time does nothing.
  - Past the deadline, the fallback runs once: the alarm to the city's desk, or the cancellation
    (`cancelUnanswered`, injected by the container: the orders module is built on this one). A
    cancel the desk beat in the last second loses quietly (`isLostRace`). An order that left the
    wait some other way has its clock stopped.
  - The deadline and its fallback run in shadow mode too: shadow only means the machine confirms
    nothing itself.
  - In live mode the machine learns its mistakes: a desk cancel or a failed trip after the autopilot
    confirmed is a false confirm, a delivery a right one (`recordOutcome`); a customer's own cancel
    is not counted.

- Sensors (`policy.sensors`): the courier as the desk's eyes. On their weighing report
  (`events/handlers/sensors.handler.ts`) a missing good comes off sale for a few hours
  (`ProductsService.hideAsMissing`, back via `jobs/workers/restore-hidden-product.job.ts`), and a
  scale photo answers the waiting «Покажите товар» (`LooksService.answerFromScale`); a fresh one
  answers a new ask on the spot, and a courier at the stall may answer it (`GET /looks/at-stall`).

- Substitutions (`policy.substitutions`): how long a customer who chose «Позвонить мне» has to answer
  the courier's in-app question about a missing line, and what stands if they do not. The questions
  themselves live in the orders module (`SubstitutionsService`); this module only holds the policy
  and counts the answers for the stats.

- Sweep (`jobs/workers/autopilot-sweep.job.ts`, every minute): picks up whatever a lost delayed job
  left behind — overdue desk deadlines, unanswered substitution questions, goods due back on sale.

Modes: `off` (nothing written; the old `autoConfirmOrders` cash switch applies), `shadow` (the
default: decides and writes, a person still confirms), `live` (confirms what passes).

## Depends on

Prisma (`automation_policies`, `automation_decisions`, `orders`, `substitution_asks`), the cache, the job queue, the
realtime publisher, and the admin module's `autoConfirmOrders` switch.

## Exposes

`GET/PUT /automation/policy`, `GET /automation/stats?days=`, `GET /automation/decisions?orderId=`.
Reading needs `order:read_any`; changing the rules needs `settings:write`.
