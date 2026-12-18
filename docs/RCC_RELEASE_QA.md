# RCC release QA — 18 December 2026

Scope: existing EWU bot and RCC workbook, for separately identified civilian projects only. No live platform credentials, actual candidate data, or production integrations were used in these checks.

## Reproduced in an isolated environment

- The SQLite deletion handler registered a pending request and suppressed an unsent legacy CRM outbox event. The application was not immediately erased. The RCC Apps Script receiver writes records but has no matching removal flow. Do not equate acknowledgement with completed deletion.
- The SQLite snapshot opened read-only, passed its integrity check, matched its manifest checksum and contained the expected synthetic marker. After removal from the active fixture, re-running the snapshot routine returned the original cached manifest, and the marker remained in that backup. This is a one-off copy, not verified ongoing backup rotation or an end-to-end rights workflow.
- Synthetic CRM’s source, status, and timeout calculations were exercised separately from the Telegram network; synthetic rows from this run were removed. The working workbook did not receive any candidate test data.

## Conditions before enabling live writes or CV records

1. Record each approved civilian vacancy with the employer, the separately identified civilian project/output, evidence reference, approver, vacancy ID and review date. No vacancy may be inferred from its role title. Allow only the approved IDs in both configurations and reject mismatches by default.
2. Confirm the production bot is actually running, establish the last restorable service and volume state, and verify snapshot recovery against an isolated copy with a known synthetic marker. Do not promote if rollback is unavailable. Use no second poller on the production token.
3. Assign a controller-approved deletion handler. Keep collection paused for a pending request; reconcile the application ID across active storage, RCC tabs, queues and permitted file references. Review backups and retention with the controller; restoring a backup must not reintroduce a completed deletion into active use. Do not claim deletion until there is evidence of completion or a documented exception.
4. With the verified receiver configured for an isolated test workbook, check one synthetic application, signed delivery, retry after timeout, no duplicate, first-source attribution, optional synthetic PDF metadata if enabled, status update, dashboard recalculation, and private report delivery. Clear only test-marked entries. Use pre-launch settings and rollback if output diverges. Do not enable CV intake until scope and lifecycle checks pass.

This document is verification evidence, not proof of production deployment or legal compliance.
