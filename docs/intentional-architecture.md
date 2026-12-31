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
- **Payment Terms:** Corporate credit accounts use strictly two clean options: `3 days from invoice date` or `7 days from invoice date` (no small/large company labels). New accounts start on 3 days. Pay-at-booking is stored as `NULL`, including accounts that previously used Immediate `0`. The team can set 3 days, 7 days, or pay-at-booking. `[TO CONFIRM WITH DAVID]` `3-day / 7-day payment terms only`
- **No Card-at-Booking for Credit Accounts:** Corporate credit bookings hide the `"pays at booking by card"` prompt and `Pay Now`. `dueNow` is `0` for 3-day and 7-day credit even when `paymentPlan` is null. Non-credit accounts still pay at booking.
- **Admin-Only Introducer Link:** Which introducer referred a corporate partner is strictly hidden from the corporate partner portal.
- **Month-End Consolidated Invoices:** Credit corporate partners have exactly one consolidated invoice per `Europe/Amsterdam` billing month (`period = YYYY-MM`, invoice number `C-YYYYMM-{kvk}`). The billing month is the booking pickup month in `Europe/Amsterdam`. The issue date is the last calendar day of that month, and the due date is that issue date plus the company's 3 or 7 days. Confirmed, completed, and paid corporate bookings in that month attach to that invoice, including private occasions and bookings whose stored terms were left Immediate by the retail lead-time rules, unless the company itself pays at booking (`payment_terms_days` is `NULL`) or the ride was already paid through its own single-ride Mollie checkout. New accounts default to 3 days. Corporate bookings take the company's 3-day or 7-day terms and are not charged the retail deposit or a single-ride card checkout. The month total is recalculated across every active non-cancelled booking in the month whenever a corporate booking is confirmed, repriced, or cancelled. The invoice tracks Total, Paid, and To Be Paid. Paid is the EUR already received through Mollie or settled bookings. If To Be Paid is greater than zero, the invoice stays `OPEN` and Pay Now charges only that remaining balance. A later confirmation in the same month reopens a previously `PAID` invoice to `OPEN` without dropping amounts already paid. Settlement of a Mollie payment adds that payment to Paid, marks the bookings covered by that checkout `Paid`, and returns the invoice to `PAID` only when To Be Paid is zero. A superseded Mollie checkout is cancelled when the amount changes, and a payment on a non-current checkout alerts the team.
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
