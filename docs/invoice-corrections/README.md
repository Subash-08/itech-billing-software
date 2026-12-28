# Invoice corrections and customer accounts — implementation handoff

Prepared 17 December 2026 from source and independent reviews. Implementation has now been added and tested in isolated local databases. Start with IMPLEMENTATION_REPORT.md for delivered scope and limits, and MANUAL_CHECKS.md for the store workflow. The original requirement/design files remain the baseline; they do not imply every planned case has been implemented or passed.

Read in this order.

1. REQUIREMENTS.md records user requirements and required safeguards.
2. CURRENT_CODE_AND_DEPENDENCIES.md identifies existing behavior, reusable functions and integration traps.
3. IMPLEMENTATION_PLAN.md defines the proposed technical approach and delivery order.
4. ACCEPTANCE_TESTS.md defines expected outcomes and failure cases.
5. DECISIONS_AND_TRACKER.md records unresolved choices, progress and instructions for the implementing agent.

All paths in this package are relative to D:/AI/itech. Line references are discovery anchors and must be rechecked after code changes. Existing uncommitted remediation changes predate this task and must be preserved.

The goal is a simple Correct invoice / Cancel invoice / Return or exchange workflow with an accurate customer account, permanent history, correct stock and reconcilable Daily Closing. Source inspection establishes implementation presence, not runtime correctness.

Reviewers covered financial/closing integration, stock/serial/warranty/service dependencies, and UI/print/permissions. The implementation report distinguishes source review, automated transactions, authenticated HTTP tests and remaining manual checks.

Implementation must follow approved decisions, record the exact files changed, and attach actual test evidence. Do not mark proposed functionality as implemented merely because a document describes it.
