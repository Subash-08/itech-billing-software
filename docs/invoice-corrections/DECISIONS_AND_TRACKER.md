# Decisions and implementation tracker

## Status

Implementation is in progress on 17 December 2026. Financial corrections, protected cancellation, linked replacement/additional-item/exchange drafts, customer account integration, dated reporting and adjustment records are implemented. Local transaction tests and authenticated HTTP checks have passed; see IMPLEMENTATION_REPORT.md for exact coverage and remaining release gates. Existing unrelated remediation changes were preserved. Production was not modified or deployed.

Final verification for this delivery: 68 existing regression tests passed; 14 real local transaction scenarios passed; 12 authenticated HTTP checks passed; focused dated-event tests passed; final TypeScript and whitespace checks passed; final production build passed with one page worker after an unrestricted-worker memory failure. Manual browser/device/print acceptance, accountant policy and the explicitly restricted advanced cases remain open. No production-ready claim for the full acceptance catalogue is made.

## Decisions needing confirmation before affected implementation

| ID | Choice | Proposed position | Status |
|---|---|---|---|
| D01 | Reuse an issued/cancelled number for a distinct new sale | Permanently reserve it. Same-sale corrections retain original identity; replacement gets fresh number plus Replaces link. User explicitly requested reuse, so this disagreement is recorded | NEEDS USER/ACCOUNTANT CONFIRMATION |
| D02 | Reopen historical closings or current-day corrections | Current open-day events for routine changes. Historical reopen/reclose is a separate project | PROPOSED |
| D03 | Post-sale commercial discount vs GST-adjusting credit/debit | Define accountant-approved document/tax policy and required evidence; do not infer from a generic reduce button | NEEDS ACCOUNTANT POLICY |
| D04 | Adjustment as separate receivable or invoice effective due | Keep receipt targets compatible with invoice-level due, adjustment subledger and dated statement entries | PROPOSED |
| D05 | Payment visibility on invoice | Reuse existing payments template toggle; user wants payment/due tracked separately | EXISTING CAPABILITY; PRESERVE |
| D06 | Correction permission administration | Explicit server-side capability; controlled administrator grant. Existing Identity has no such role/capability | NEEDS IMPLEMENTATION DESIGN |
| D07 | Cancellation when goods delivered / no delivery evidence | Explicit validation and confirmation of actual disposition; route complex cases through returns/settlement | PROPOSED |
| D08 | Reduced-value exchange/used-condition return | Agree eligible return value, tax and stock valuation/write-down treatment; do not invent zero cost or loss | NEEDS BUSINESS POLICY |
| D09 | Existing totalPaise and credit-field semantics | Produce a field transition table and shared liability helper before writing mutations; prevent double credits | REQUIRED DESIGN GATE |
| D10 | Exchange atomicity | Prefer one reviewed transaction where existing helper boundaries permit it. Otherwise persisted staged workflow with visible/resumable status and safe reserved credit | NEEDS CODE-LEVEL DESIGN |
| D11 | Wrong-customer correction and linked quote/job | Controlled cancellation/reissue/reallocation path; never silent customer reassignment | PROPOSED |
| D12 | Correction posting date and real historical money error | Current business date for ordinary adjustments; separately investigate original receipt/account error | PROPOSED |

D01 must be addressed explicitly in review. Do not silently implement number reuse or silently mark that user request complete. Current legal/accountant confirmation must precede any nonstandard numbering or tax treatment. The current invoice-number uniqueness index is not approval to reuse numbers.

## Implementation tracker

| Stage | Requirements | Status | Evidence needed |
|---|---|---|---|
| Source review and requirements | R01–R40 | DOCUMENTED | CURRENT_CODE_AND_DEPENDENCIES.md |
| Confirm decisions and field transitions | D01–D12 | PENDING | Approved choices and transition table |
| Liability/event/permission foundation | R18–R25,R30–R36 | IMPLEMENTED; LOCAL TESTS PASS | Tenant/capability/origin/version/idempotency checks |
| Financial-only corrections and settlement | R06,R08–R11 | COMMON FLOWS VERIFIED | Actual receipts, due-first reduction, available credit, exact tax rounding |
| Dated reports/closings and outputs | R07,R12,R16,R29–R31 | IMPLEMENTED; PARTLY RUNTIME VERIFIED | Cashbook/statement/Sales/CSV checked; remaining exports and signed closing manual gate |
| Cancellation and replacement identity | R03,R04,R23,R28 | IMPLEMENTED WITH RESTRICTIONS | No number reuse; no paid/returned/claimed/service-linked cancellation |
| Stock/serial/exchange/service/warranty | R05,R13,R26–R28 | STAGED EXCHANGE IMPLEMENTED; ADVANCED CASES BLOCKED | Exact return/issue/credit workflow; wrong-record corrections remain unimplemented |
| Simple UI and notifications | R19,R37,R38 | IMPLEMENTED; MANUAL REVIEW PENDING | UI compiles; no physical-device or PDF appearance certification |
| Isolated acceptance and production gate | R15,R35,R40 | PENDING | Executed ACCEPTANCE_TESTS results, restore evidence |

## Instructions for the implementing agent

1. Read all six files and the repo AGENTS.md, relevant Next.js bundled documentation and preserved FINANCIAL-INVARIANTS.md.
2. Inspect current source and Git diff. Do not overwrite earlier remediation or another agent's work.
3. Recheck source anchors and existing APIs rather than reconstructing from memory.
4. Resolve only the decisions needed for the next stage. Continue independent design/test work while a decision is pending.
5. Maintain this tracker with exact changed files, migrations prepared/applied, tests run/results, blockers and next action. Do not label source review as runtime pass.
6. Reuse existing transaction/idempotency, canonical serial transitions, receipt/credit allocation and saved snapshots.
7. Verify test database identity and restricted credentials before mutation tests. Inspect existing tests because some load .env.local. Protect production data, indexes and external side effects.
8. Run independent financial expectations, failed-write rollback, concurrent posting and date-range export/closing tests. Preserve staff profit visibility boundaries.
9. Keep code readable and focused. Do not add duplicate customer ledgers, manual balance overwrites or a second money source of truth.
10. Update the map whenever a schema/reader changes. Search all consumers of total/due/paid/status/issuedSnapshot, not just the invoice screen.
11. Run applicable type/build/regression checks. No deployment, remote push or production migration occurs without the relevant authorization.
12. Record any unimplemented scope accurately. The purchase-bill-edit request remains a separately specified future task.

## Agent collaboration record

Financial review identified receipt-reversal caps, statement date-range integration, closing sales/tax versus profit integration, permission gap and historical cancellation filters.

Stock review identified archived-master limitations, physical-return NoStock rejection, exact allocation/cumulative cost slicing, serial/warranty replacement chain, service part double-consumption risk and missing delivery evidence.

UI review identified existing print payment toggle, actual receipts mislabelled as total-minus-due, cancelled original snapshot handling, current receipt target compatibility, multi-bill settlement reuse and notification invalidation.

The lead consolidated these findings into R18–R40, the implementation design and acceptance catalogue. No agent changed source code or connected to a database during this task.
