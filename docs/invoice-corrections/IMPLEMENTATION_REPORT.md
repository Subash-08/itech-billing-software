# Invoice correction implementation report

Work date: 17 December 2026. Project: `D:/AI/itech`.

## What changed

| Area | Delivered behavior |
|---|---|
|Drafts|Existing edit/discard retained. Empty linked drafts cannot be issued.|
|Issued invoices|Correct invoice supports increase/reduction, reason, affected item, preview and confirmation. The original issued snapshot and totals remain stored.|
|Customer accounts|Reduction clears due first; excess becomes available credit. Increase adds due. No invented Cash/Bank movement.|
|Permission|Explicit server-side correction permission, independent of profit unlock. Controlled operator grant/revoke script with audit.|
|Tax/rounding|Commercial and item-specific tax changes are distinct. Cumulative integer-paise calculations reverse odd-paise CGST/SGST correctly. Accountant policy approval remains required.|
|Cancellation|Only unsettled, undelivered mistaken bills without later payment/credit/return/claim/service links qualify. Exact stock/serial restored once; original number retained.|
|Replacement|Fresh linked draft from cancelled invoice; stock must be selected again. Discarded draft chains retain history.|
|Additional goods/exchange|Persisted linked draft after a recorded return, or for additional items. Return, new issue, credit application and actual payment remain explicit saved steps.|
|Returns after corrections|Adjusted entitlement prevents duplicate concessions. Ambiguous multi-item whole-bill adjustments and corrected round-off returns stop for reconciliation.|
|Dates and closing|Corrections/cancellations and returns affect their posting date. Closed snapshots are preserved. Older open-date returns use current-day profit adjustments. Correction-only dates count as activity.|
|Cashbook/reporting|Dated events feed sales totals. Returns reduce sales on the return date; the old invoice's historical net sale is not retroactively rewritten.|
|Documents|Original invoice retained; separate adjustment PDF record added. Actual receipts are separate from advances/credits/due in views and exports.|
|Safety|Tenant/origin/capability/version/idempotency/business-day checks. Hidden profit remains hidden in previews, history and cached retries. Missing legacy balances/tracking/totals and wrong serial ownership fail for reconciliation.|
|Linked ownership|Replacement/follow-up drafts retain the original customer. Quotation replacement links remain controlled.|

The cancelled original stays internally issued with an explicit cancellation flag, preserving original-date history and permanent number reservation. Current eligibility uses its effective cancelled state and dated events record the reversal. Do not replace this with a status-only mutation.

## Files changed for this feature

- New core: `server/invoice-corrections.ts`, `server/invoice-correction-schema.ts`, `server/invoice-lifecycle.ts`, `server/invoice-dated-events.ts`, `lib/invoice-liability.ts`.
- New routes under `app/api/sales/invoices/[id]`: `corrections`, `cancel`, `replacement`, `follow-up`.
- Linked services: customer ledger, sales service/returns, closing service, money service and database index manifest.
- Readers: company dashboard/reports/attention, customer profile, invoice export and ZIP routes; domain payment helper and API mappers.
- UI: new invoice-corrections component; document actions, Cashbook and dashboard labels.
- Operations/tests: correction-permission CLI, portable local integration test, package test command and report mock fixture.
- Documentation: this report, MANUAL_CHECKS.md and the requirement tracker.

Earlier unrelated store/auth/dashboard remediation and Markdown cleanup in the working tree were preserved; they are not newly delivered invoice-correction work.

## Tests executed

| Check | Result |
|---|---|
|Existing automated suite|68 passed, zero failed on the final regression run. Includes domain/financial/report tests; not exhaustive production-DB coverage.|
|Real local MongoDB transactions|14 passed, including actual return, replacement issue, exact stock and customer-credit application.|
|Authenticated production-build HTTP smoke|12 passed: sign-in, unauthenticated rejection, capability/origin/tenant gates, profit masking, correction, Sales/CSV, closed-day rejection and replay after closure.|
|Dated-event reader|Focused local checks passed for return signs/tax components, date separation and row limits. Final transaction tests verify dated Cashbook and statement totals.|
|TypeScript|Passed during integration and the build's TypeScript stage.|
|Build|Final-source production build passed with fewer page workers (`CIRCLE_NODE_TOTAL=2`, only for that command). The initial unrestricted run exhausted local worker memory after compilation; no application build configuration was changed.|
|Physical mobile/browser/PDF appearance|Not certified. Follow MANUAL_CHECKS.md.|
|Production Atlas/deployment/account grants|Not performed.|

The 14 transaction scenarios cover partial payments plus a ₹2,000 concession; paid-invoice credit; ₹5,000 increase; stale/foreign requests; cancellation/replay/replacement; paid cancellation refusal; concurrent version conflict; odd-paise tax reversal; return → linked draft → replacement issue → advance use; ambiguous-return rollback; Cashbook/statement totals; exact serial ownership; missing legacy counter refusal; and closed-day rollback.

Local-only databases: `itech_invoice_correction_test` and `itech_invoice_correction_http_test`, on a dedicated MongoDB 8.0.4 replica set at localhost. No application environment file is loaded by the transaction test. The HTTP test overrides database variables explicitly. Later dated-return refinements received focused local checks after the initial HTTP smoke.

Evidence: `C:/Users/Dell/Documents/ChatGPT/itech/Invoice Correction Verification` contains regression/build/integration logs and HTTP script/results. The test server and dedicated database process are stopped after verification. A temporary index-build disk threshold adjustment affected only the isolated local MongoDB process, never Atlas/application configuration.

Developer rerun: start a separate local replica set named `correction-test` on `127.0.0.1:27029`, then run `npm run test:invoice-corrections:local`. The test hardcodes that localhost destination and dedicated test database, resets only its synthetic tenant fixtures, and never loads `.env.local`. It is intentionally excluded from ordinary `npm test`.

## Production gates and remaining scope

### Follow-up: account access review and correction permission

The Company users screen previously hardcoded `Operator`; there is no persisted Owner/Manager/Staff authorization model or team-role administration endpoint. The internal `Owner`/`Staff` UI state tracks profit unlock and is not a permanent account role. Adding a role name to MongoDB alone would not implement server authorization.

The approved `subashm0812@gmail.com` account was verified as the sole user in its enabled company in the configured `itech_dev` database. Its `invoiceCorrectionsAllowed` flag was absent. At the user's request this specific flag was enabled through the controlled CLI with an audit entry, then read back as true. No account role, invoice, stock, customer balance or closing was changed by this grant. This is a later, explicitly scoped database permission change; the earlier implementation/testing work above did not mutate production data.

The profile API now exposes the actual correction permission, independently of profit unlock. Settings shows Company user, correction status and separate profit protection rather than implying full role-based access. Refresh access is available; the correction component reloads permission when the profile flag changes. The CLI now also verifies the company is approved and enabled before granting access.

Focused verification: 19 remediation/access tests passed, including three new profile-permission cases (absent, Boolean true and invalid string), and TypeScript passed. Other previously passed broad workflows were not redundantly rerun for this display/access change. A local disk-space failure interrupted one tool launch; generated stopped local MongoDB test data was cleaned up, preserving logs/source. The following TypeScript and script syntax checks completed normally.

To manage correction access for other accounts, the system administrator uses `scripts/invoice-correction-permission.mjs` with explicit database variables, the exact approved email, `allow` or `deny`, and `--confirm`. There is no user-facing role assignment or self-grant endpoint. Full role management needs a separately defined permission matrix, owner bootstrap, company membership/invitation and server guards; it was not silently introduced here.

1. Verify a real database backup and recovery. Review index manifest version 5 and the new tenant/invoice/date indexes. No production migration was run.
2. Grant correction permission only to suitable approved accounts, then test allowed and disallowed staff.
3. Complete the manual workflows, original/adjustment printing and mobile checks.
4. Approve commercial versus tax-adjusting document policy with the business/accountant. The adjustment download is evidence, not a claim of statutory GST credit-note or e-invoice compliance. Returns after commercial concessions particularly require this review.

Not implemented: reuse of cancelled issued numbers for a distinct new sale; hard deletion or overwriting of issued history; wrong-recorded product/serial edits without a physical return; billing customer/GST/supply-identity alteration; historical reopen/reclose; editing posted purchase costs/bills. The old-number reuse request remains an unresolved decision, not a completed feature.

Whole-bill mixed-item return allocation, corrected-rounding reconciliation and advanced consumed-credit/refund reversal chains are not certified. Unsafe cases are rejected for review. No claim is made that every acceptance-catalogue case or every existing application feature is production-certified.

## Simple workflow

```mermaid
flowchart TD
  A[Open invoice] --> B{What needs changing?}
  B -->|Unissued draft| C[Edit or discard normally]
  B -->|Agreed amount change| D[Reason and preview]
  D --> E[Post dated adjustment]
  E --> F[Update due or customer credit]
  F --> G[Record actual payment separately]
  B -->|Undelivered unpaid mistake| H[Validate cancellation]
  H --> I[Restore exact stock and retain original]
  I --> J[Fresh linked replacement draft]
  B -->|Goods returned| K[Record return and condition]
  K --> L[Clear old due and retain remaining credit]
  L --> M[Linked replacement draft]
  M --> N[Choose stock and issue]
  N --> O[Apply credit and settle real difference]
  E --> P[Posting-date reports and closing]
  O --> P
```
