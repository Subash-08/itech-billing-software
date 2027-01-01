# Ubuntu and Cloudflare Tunnel deployment checklist

Scope: guidance for the user's self-hosted website and billing CRM. Local CRM source was reviewed. No SSH session, Hostinger account, Cloudflare account, deployed website, production configuration or server resource measurements were available. This is a prioritized checklist, not certification that the deployment is secure. No application or server settings changed.

## Confirmed in the local CRM

- `server/better-auth.ts:24` configures production authentication limits using database storage: sign-in 8 requests/15 minutes, sign-up 3/15 minutes, general authentication 60/minute. Verify actual client identification through the production tunnel before relying on these limits.
- `server/auth.ts:47` restricts storage configuration attempts, `:61` restricts upload preparation, and `:137` restricts profit unlocking to 5 attempts/15 minutes. These are targeted limits, not proof that all APIs are covered.
- `server/auth.ts:17` checks request origins. Maintain exact approved domains rather than wildcard origins.
- `server/origins.ts:35` reads APP_ORIGIN and BETTER_AUTH_URL and rejects conflicting values. When neither is set, production falls back to the old Vercel domain. Set both explicitly to the current CRM HTTPS origin.
- `server/db.ts:60` uses a connection pool capped at 10 per client/process. More app processes multiply possible database connections; do not add workers without checking limits and memory.
- `next.config.ts:3` has no custom response-security header policy visible. Headers might be applied at Cloudflare or a reverse proxy; inspect the deployed responses before treating them as absent.
- `components/settings.tsx` states that separate Owner/Manager/Staff roles are not configured. Shared company operations, invoice correction permission and profit unlock are distinct controls.

## Priority 1: protect accounts, data and server access

1. Use a supported Ubuntu release. Apply security updates and arrange reboots outside billing hours. Keep Node, cloudflared and application dependencies on supported, tested versions.
2. Enable two-step login on Hostinger, Cloudflare, source hosting and MongoDB Atlas. Keep recovery codes offline.
3. Use an SSH key and a personal administrator account. Test a second connection and provider console before disabling root/password SSH access. Restrict SSH to an approved address or private access route where practical.
4. Run the website and CRM as separate unprivileged services. Use separate folders, secrets and database users. Restrict file permissions on configuration and tunnel credentials.
5. Bind app ports to localhost if cloudflared runs on the same machine. Do not expose app ports, database ports or management panels publicly. For containers, bind published host ports to 127.0.0.1 rather than every interface.
6. Hostinger firewall and Ubuntu firewall rules should agree. Preserve an administrative recovery path before tightening rules. With all web access through Tunnel, incoming web ports need not be publicly open. Permit required outgoing tunnel traffic on port 7844, plus required DNS, HTTPS, database and update traffic.
7. Keep the CRM hostname separate from the public website. Optional Cloudflare Access can limit CRM access to approved staff; test login, PWA and downloads before rollout. Keep app login as well.
8. Keep production and demo/test databases separate. Do not carry QA transactions into a real company without an explicit migration plan.

## Priority 2: backups that can actually be restored

- Back up MongoDB data independently from the VPS. A Hostinger VPS snapshot does not capture a database hosted in Atlas.
- Back up private uploads, logos, attachments, stored PDFs, environment configuration and tunnel/service configuration. Protect copies with encryption and limited access.
- Use daily backups as a minimum for a small billing store and choose more frequent recovery if losing a day's bills is unacceptable. Consider Atlas point-in-time recovery where the selected plan supports it.
- Suggested starting retention: 7 daily, 4 weekly, 3 monthly copies, adjusted to storage and business needs. This is a recommendation, not a statement of included Hostinger retention.
- Store a copy outside the VPS/provider account. Restore into a separate test location monthly. Verify an invoice, receipt, serial, supplier bill and closed day together.
- Hostinger currently documents two weekly backups and an optional daily backup add-on. A manual snapshot is short-lived, so it cannot replace a longer backup history. Check the actual hPanel subscription.

## Priority 3: rate limits and request protection

Use Cloudflare to reject obvious abuse early and the app to enforce limits per signed-in user/company. Do not apply one tiny per-IP limit to every API: a shop may have several staff behind the same Internet address.

Suggested additional app limits to trial, not already-implemented guarantees:

| Action | Starting policy |
| --- | --- |
| Login and signup | Keep existing app limits; verify tunnel client IP handling |
| Ordinary API reads | Measure real peaks first; allow normal multi-tab polling |
| Large report/PDF ZIP jobs | 5 starts/minute per user; 1 active large job per user |
| Opening spreadsheet previews | 5 starts/minute per user; 1 active preview per user |
| Search | Short typing delay and bounded results |
| Issue/cancel/refund | Protect against duplicate submission using existing unique action IDs; rate limits are additional protection |

Return HTTP 429 and a clear wait/retry message when a request limit is exceeded. Do not show CAPTCHA HTML inside API responses. Cloudflare rule counts and controls depend on the plan; use the most limited edge rule for the most exposed endpoint rather than assuming unlimited rules. Trust visitor IP headers only through a verified trusted tunnel/proxy chain. Confirm two staff are not accidentally counted as one localhost client.

## Priority 4: correct production setup and speed

- Run a production build and production start, never `next dev` on the public service. Set NODE_ENV=production. Set APP_ORIGIN and BETTER_AUTH_URL to the exact public CRM HTTPS domain. Use a strong independent BETTER_AUTH_SECRET and keep it stable across normal releases.
- Use one process manager such as systemd, PM2 or a container restart policy. Enable website, CRM and cloudflared startup after reboot. Avoid multiple managers fighting over the same process.
- Cloudflare Tunnel can connect directly to a localhost app. A local Nginx reverse proxy is useful for extra connection/request controls and follows Next.js self-hosting guidance; adding it is not a reason to reopen public ports. Preserve streaming and appropriate forwarded headers.
- Cache versioned static JS/CSS, fonts and public images. Bypass shared caching for authenticated CRM pages, private API responses, invoices, customer data and private files. Preserve appropriate Cache-Control and Next.js Vary headers. Do not use Cache Everything on the CRM hostname.
- Keep financial data server-authoritative. Never use browser/PWA caches as proof of payment or stock availability. Do not queue financial mutations for automatic replay after connection loss.
- Put Atlas near the app server where possible and allow only necessary server egress IPs. Keep queries limited and paginated. Check actual slow queries before adding indexes; do not add an index for every field.
- Measure app CPU, RAM, disk, database time, request time and payload size. Compare typical loads plus two or more staff working together. Set an initial page-data goal such as under 1 second for ordinary warm requests; this is a target, not a measured outcome.
- Build outside busy hours or in a separate build environment if builds compete with live billing. Preserve the previous working release for rollback.

## Priority 5: monitoring and PWA checks

- Alert when the website, CRM or tunnel is unreachable, backups fail, disk space runs low or memory is under sustained pressure. Rotate logs so they cannot fill the disk.
- Never log passwords, session cookies, tunnel tokens, database URLs or full customer/request bodies. Keep operational errors and financial audit history separate.
- If adding browser security headers, test print/PDF, uploaded images, login and PWA. Roll out a script policy in report-only mode before blocking scripts.
- Test Android installed app and iPhone Add to Home Screen: login/logout, file picker, spreadsheet preview, invoice PDF, payment, reconnect, back navigation and keyboard layout.
- Ensure inputs/buttons remain usable on narrow screens; tables may scroll within their own container. Respect device safe areas and avoid fixed buttons covering form fields.
- When offline, show a connection message and keep form entries. Do not display a failed invoice/payment as successful. After reconnection check the transaction result before resubmitting.

## Before real billing

1. Verify login and unauthorized API access on the final domain.
2. Issue one test invoice, collect a partial payment and settle the balance. Check stock, serials, account movements and daily closing together.
3. Confirm invoice correction/cancellation permissions and account protections.
4. Download a PDF and an Excel export, upload a small allowed file, and test a rejected file.
5. Test configured rate limits with a small controlled test, not a production stress test.
6. Restart services during an agreed quiet period and verify automatic recovery.
7. Restore a backup to a separate location and check linked business records.
8. Check that direct server-IP app access is blocked while domain access works.

## Information needed for a server-specific review

Ubuntu version, CPU/RAM/disk, Hostinger plan if used, public website and CRM domains, whether Atlas is still used, process manager/container setup, local reverse proxy if any, backup plan, Cloudflare plan and expected simultaneous staff. Do not share passwords, tokens, private keys or full .env files.

## Official sources

- Hostinger server firewall: https://www.hostinger.com/support/4805502-how-to-set-up-a-firewall-at-vps/
- Hostinger VPS security: https://www.hostinger.com/tutorials/vps-security/
- Hostinger backup retention: https://www.hostinger.com/support/1583232-how-to-back-up-or-restore-a-vps-at-hostinger/
- Cloudflare Tunnel firewall: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/
- Cloudflare rate limiting: https://developers.cloudflare.com/waf/rate-limiting-rules/
- Cloudflare visitor headers: https://developers.cloudflare.com/fundamentals/reference/http-headers/
- Cloudflare private cache control: https://developers.cloudflare.com/cache/concepts/cache-control/
- Next.js self hosting: https://nextjs.org/docs/app/guides/self-hosting
- MongoDB Atlas network allowlist: https://www.mongodb.com/docs/atlas/security/add-ip-address-to-list/
- Ubuntu updates: https://ubuntu.com/server/docs/how-to/software/automatic-updates/
