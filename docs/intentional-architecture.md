# Ecram Execs (`ecram-execs-nextjs`) — Intentional Architecture & Business Rules

> **Purpose:** This document defines intentional product requirements, business rules, security boundaries, and UI decisions for `ecram-execs-nextjs`. Automated reviewers, pre-push checks, and AI assistants (Claude / Cursor) must treat everything listed below as **intentional design** and **not** flag them as regressions, bugs, or missing features.

David's Priority 1 (6 messages, 5–6 Jan 2026) covers Introducer Admin, the Introducer Portal, and Dutch *Zelf-facturering* into Moneybird. Priority 2 covers Corporate Partner Admin and the Corporate Partner Portal.

---

## 1. Introducer Program & Dutch Self-Billing (*Zelf-facturering*)

### 1.1 Per-Company Commission Tier Clock (Intentional Change)
- **Rule:** Commission tiers (`Year 1: 2.5% → Year 2: 2.0% → Year 3: 1.5% → Year 4: 1.0% → Year 5+: 0.5%`) are calculated **per referred corporate company**, NOT from the introducer's account creation date.
- **Anchor Date:** Each referred company's Year 1 (2.5%) clock starts independently on `firstCompletedBookingDate` (the date that specific company completes its first booking) and steps down every 12 months.
- **Revenue Basis:** Commissions accrue **only** on net revenue (`ex. VAT`) from bookings that are settled `PAID` with verified received funds (`paidAmount > 0`). Unpaid `Completed` corporate-credit rides are excluded. A booking already stored on an earlier invoice's `commissionedBookingIds` is never commissioned again, including after a skipped month.
- **Late payments:** A payment dated before an earlier cutoff but synced afterwards is commissioned on the next invoice if that booking id is not already commissioned.
- **Clawbacks:** Mollie refunds and Moneybird credit notes are deduplicated per booking. A clawback applies only when that booking id appears on a previously commissioned invoice. A booking paid and refunded inside the same unbilled month is not clawed back.
- **Crons:** Introducer self-billing generate and auto-release crons stay disabled (`INTRODUCER_SELF_BILLING_CRON` is not `1`) until Blocker 6 commission is verified and David approves the first invoices.

### 1.2 Admin-Only Onboarding & GDPR Privacy Boundaries
- **No Self-Signup:** Public signup for introducers is intentionally disabled. Only authenticated admins can create introducer accounts and send password-setup invite links.
- **Read-Only Portal Profile:** Introducers can view their identity, VAT status (`21% Dutch VAT`, `0% EU reverse charge`, `Non-VAT` / *Zelf-facturering*), and EUR SEPA IBAN/BIC details in read-only mode. Self-editing is intentionally blocked.
- **Editing live records:** Admins may save an existing introducer with incomplete legacy fields. New introducers still require a complete profile.
- **Hidden Admin-Only Documents:** Signed Introducer Agreements, Schedule A addendums, and internal notes are strictly restricted to admin sessions and must never be returned in introducer API payloads.
- **Strict GDPR Rule:** Introducer Portal endpoints and UI must **never** expose individual passenger names, pickup/dropoff locations, flight numbers, or trip-level details—only aggregated per-company net revenue and commission totals.

### 1.3 Monthly Self-Billing & Moneybird Automation
- **48-Hour Review Window:** Month-end self-billing drafts (*"Factuur uitgereikt door afnemer"*) are published in `pending_review` state with a 48-hour countdown (`Approve Now` or `Report Discrepancy`). **Nothing is sent to Moneybird during this 48-hour window.**
- **Moneybird Direct Dispatch:** Upon manual approval (`Approve Now`) or automatic expiry of 48 hours without discrepancy, the system generates the final PDF (without draft watermark), sets the due date to **5 banking days** from release, and emails **1 PDF per email** directly to the server-side `MONEYBIRD_INCOMING_EMAIL` address in the `To:` field (never `BCC`, never exposed client-side). A failed Moneybird send is retried and alerted to the team. `Reopen` regenerates a fresh draft PDF and sends a new review email.
- **Billing calendar:** Month bounds, review deadlines, and due dates use `Europe/Amsterdam`.

---

## 2. Corporate Partner Accounts & Portal

- **Multiple Authorised Users:** Corporate accounts intentionally support multiple authorised bookers (EAs, travel managers, executives) alongside the main company account manager, matching Schedule A of the Corporate Account Agreement.
- **Password reset boundary:** A `corporate_contacts` reset is issued only when the matching live user (`status <> 'removed'`) is `company_admin` and that user's email matches `corporate_contacts.email`. An authorised booker resets only `corporate_users.password_hash` and never the company login or `syncCompanyAdmin`.
- **Company suspension:** `corporate_contacts.suspended_at` blocks login, portal sessions, password reset, and invite setup. Admin suspend sets `suspended_at` and deletes that company's sessions. Forgot-password and setup never clear `suspended_at`; only an explicit admin unsuspend does.
- **Dual Role Support:** A corporate user email is intentionally permitted to also hold an Introducer account, while duplicate emails across corporate primary/authorised user tables are blocked. Billing emails may be shared across companies.
- **Payment Terms (client decision, David, 30 Dec 2026):** A company has a payment window of `3` or `7` days, or none. New accounts start on 3 days. No window (`payment_terms_days` NULL, shown as "Pay at booking (terms withdrawn)") is for a company that lost its terms; only the team sets it. A form value that is empty or unreadable is refused and never read as 3 days; a form that does not send the field leaves the account as it is.
- **Card at booking only without a window:** A company with a 3- or 7-day window is not asked to pay at booking: its bookings are invoiced. A company without a window pays each booking in full at booking, like a private customer (`paymentPlan` set, Mollie checkout), and those bookings stay off the monthly statement. Retail bookings still pay at booking.
- **Admin-Only Introducer Link:** Which introducer referred a corporate partner is strictly hidden from the corporate partner portal.
- **Per-booking invoices, monthly statement (client decision, David, 30 Dec 2026):** A window company is invoiced per booking in Moneybird: a booking-fee invoice (`-BF`, EUR 12.50 excl. VAT, due 3/7 days after its date) and a rest-of-fare invoice (due 3/7 days after the trip; for a trip more than 6 months ahead it is made later by the sweep). Those are the tax invoices. The monthly document (`period = YYYY-MM` by pickup month in `Europe/Amsterdam`, statement number `S-YYYYMM-{kvk}`) is a **statement of account, not a tax invoice**: it lists each booking with its Moneybird invoice numbers, each invoice's own due date and open amount, and shows VAT for information only. The month's due date is the earliest due date of an invoice still open, or none. "Pay now" on a month is a convenience: one Mollie payment for what those invoices still have open. The amount Mollie actually received is spread over the month's open lines, oldest ride first, each capped at what it has open, and each share is recorded on that booking's Moneybird invoices. A booking counts as paid only when what was received covers its whole total (a paid booking fee alone leaves it part-paid, and a rest invoice made later shows as open). Moneybird invoice rows are never marked paid locally: only Moneybird's own answer is stored. A checkout id is forgotten only when Mollie says it was cancelled, expired or failed; every paid month payment is recorded, also one on an earlier checkout or for a different amount, and a surplus or mismatch is kept on the month row and mailed to the team. Month payments are recorded by Mollie's webhook, the return from Mollie and the cron sweep; portal pages and the PDF only read.
- **Netherlands registration:** When the billing country is Netherlands, the KvK / company number is exactly 8 digits. Any other country may use letters, digits, spaces, and hyphens. `[TO CONFIRM WITH DAVID]` `KvK 8-digit rule scope`
- **Currency and bank details:** Corporate and introducer money is EUR. SEPA payouts use IBAN and BIC.

---

## 3. Lead-Time Billing, 6+ Month Deposits & Payment Reminders

- **Advance Booking Deposit Rules:** `[TO CONFIRM WITH DAVID]` `Advance booking deposit & lead-time tiers`
  - `< 6 days` before pickup: Manual admin confirmation required before payment.
  - `<= 30 days` before pickup: Full payment due upon confirmation.
  - `2–6 months` before pickup: Upfront deposit (`€12.50` fee) at booking, remaining balance due 30 days prior to pickup.
  - `>= 6 months` before pickup: Auto-confirmed with upfront deposit (`€12.50` fee); remaining balance due later.
- **Public lead time:** Customer booking calendars enforce the configured Netherlands (`Europe/Amsterdam`) lead time, including the 2-hour boundary. Admin New Booking uses `leadMinutes={0}` so the desk can enter immediate or past bookings.
- **Remaining Balance Breakdown in Emails:** For bookings > 6 months in advance (and card-expiry warning emails), customer emails intentionally include the full breakdown (**Total Fare**, **Deposit Paid**, **Remaining Balance Due**, and **Due Date**) plus a direct link to the booking payment page—not just a receipt for the initial deposit.
- **Manual Admin Reminder Button:** The `Send Payment Reminder` button on the Admin Booking Detail page for bookings with a remaining balance is an intentional manual trigger. The remaining amount is `total - verifiedPaid`, and the reminder is offered only when Mollie is enabled.

---

## 4. Booking Statuses, Fleet & UI Conventions

- **Strict Booking Status Lifecycle:** Valid statuses are `New`, `In discussion`, `Confirmed`, `Paid`, and `Completed`. Deprecated statuses (`Pending`, `Awaiting payment`) were intentionally removed. Manual selection of `Paid` in admin dropdowns is intentionally restricted where payment verification is tied to Mollie/invoice settlement.
- **Advise Me:** `"advise"` is replaced with one vehicle only when an available, unbooked car fits the full passenger and luggage count. Otherwise `"advise"` and the multi-vehicle convoy plan stay in place.
- **UI & Styling Constraints:**
  - High-contrast, minimalist layouts without gradients, neon accents, or oversized modals.
  - Company details on admin/portal views are read-only by default and unlock only when the explicit `Edit` button is clicked.
  - Admin Introducers form places the `← Back to introducers` button **above** the page title.
  - Admin Add-ons page uses a boxed container with top tabs (`Close protection bookings` and `Bookings with add-ons`), a 30-day default window, and a 50-row limit.
  - The fleet base address card (`base-card.tsx`) is intentionally not part of the Fleet UI and has been removed.
  - KvK validation enforces strictly 8 numeric digits when the country is Netherlands.
