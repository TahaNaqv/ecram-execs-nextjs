# Ecram Execs (`ecram-execs-nextjs`) — Intentional Architecture & Business Rules

> **Purpose:** This document defines intentional product requirements, business rules, security boundaries, and UI decisions for `ecram-execs-nextjs`. Automated reviewers, pre-push checks, and AI assistants (Claude / Cursor) must treat everything listed below as **intentional design** and **not** flag them as regressions, bugs, or missing features.

---

## 1. Introducer Program & Dutch Self-Billing (*Zelf-facturering*)

### 1.1 Per-Company Commission Tier Clock (Intentional Change)
- **Rule:** Commission tiers (`Year 1: 2.5% → Year 2: 2.0% → Year 3: 1.5% → Year 4: 1.0% → Year 5+: 0.5%`) are calculated **per referred corporate company**, NOT from the introducer's account creation date.
- **Anchor Date:** Each referred company's Year 1 (2.5%) clock starts independently on `firstCompletedBookingDate` (the date that specific company completes its first booking) and steps down every 12 months.
- **Revenue Basis:** Commissions accrue **only** on net revenue (`ex. VAT`) from bookings or corporate invoices that are **paid in full**. Spot-paid bookings or unpaid invoices are intentionally excluded until settled.

### 1.2 Admin-Only Onboarding & GDPR Privacy Boundaries
- **No Self-Signup:** Public signup for introducers is intentionally disabled. Only authenticated admins can create introducer accounts and send password-setup invite links.
- **Read-Only Portal Profile:** Introducers can view their identity, VAT status (`21% Dutch VAT`, `0% EU reverse charge`, `Non-VAT`), and EUR SEPA bank details in read-only mode. Self-editing is intentionally blocked.
- **Hidden Admin-Only Documents:** Signed Introducer Agreements, Schedule A addendums, and internal notes are strictly restricted to admin sessions and must never be returned in introducer API payloads.
- **Strict GDPR Rule:** Introducer Portal endpoints and UI must **never** expose individual passenger names, pickup/dropoff locations, flight numbers, or trip-level details—only aggregated per-company net revenue and commission totals.

### 1.3 Monthly Self-Billing & Moneybird Automation
- **48-Hour Review Window:** Month-end self-billing drafts (*"Factuur uitgereikt door afnemer"*) are published in `pending_review` state with a 48-hour countdown (`Approve Now` or `Report Discrepancy`). **Nothing is sent to Moneybird during this 48-hour window.**
- **Moneybird Direct Dispatch:** Upon manual approval (`Approve Now`) or automatic expiry of 48 hours without discrepancy, the system generates the final PDF (without draft watermark), sets the due date to **5 banking days** from release, and emails **1 PDF per email** directly to the server-side `MONEYBIRD_INCOMING_EMAIL` address in the `To:` field (never `BCC`, never exposed client-side).

---

## 2. Corporate Partner Accounts & Portal

- **Multiple Authorised Users:** Corporate accounts intentionally support multiple authorised bookers (EAs, travel managers, executives) alongside the main company account manager, matching Schedule A of the Corporate Account Agreement.
- **Dual Role Support:** A corporate user email is intentionally permitted to also hold an Introducer account, while duplicate emails across corporate primary/authorised user tables are blocked.
- **Payment Terms:** Corporate credit accounts use strictly two clean options: `3 days from invoice date` or `7 days from invoice date` (no small/large company labels).
- **No Card-at-Booking Banner for Credit Accounts:** Corporate credit bookings intentionally hide/suppress the `"pays at booking by card"` prompt.
- **Admin-Only Introducer Link:** Which introducer referred a corporate partner is strictly hidden from the corporate partner portal.
- **Month-End Consolidated Invoices:** Corporate invoices are generated per booking or consolidated at month-end with `3-day` or `7-day` due dates and an active `Pay Now` flow.

---

## 3. Lead-Time Billing, 6+ Month Deposits & Payment Reminders

- **Advance Booking Deposit Rules:**
  - `< 6 days` before pickup: Manual admin confirmation required before payment.
  - `<= 30 days` before pickup: Full payment due upon confirmation.
  - `2–6 months` before pickup: Upfront deposit (`€12.50` fee) at booking, remaining balance due 30 days prior to pickup.
  - `>= 6 months` before pickup: Auto-confirmed with upfront deposit (`€12.50` fee); remaining balance due later.
- **Remaining Balance Breakdown in Emails:** For bookings > 6 months in advance (and card-expiry warning emails), customer emails intentionally include the full breakdown (**Total Fare**, **Deposit Paid**, **Remaining Balance Due**, and **Due Date**) plus a direct link to the booking payment page—not just a receipt for the initial deposit.
- **Manual Admin Reminder Button:** The `Send Payment Reminder` button on the Admin Booking Detail page for bookings with `remainingAmount > 0` is an intentional manual trigger for admins to email the customer their balance payment link.

---

## 4. Booking Statuses, Fleet & UI Conventions

- **Strict Booking Status Lifecycle:** Valid statuses are `New`, `In discussion`, `Confirmed`, `Paid`, and `Completed`. Deprecated statuses (`Pending`, `Awaiting payment`) were intentionally removed. Manual selection of `Paid` in admin dropdowns is intentionally restricted where payment verification is tied to Mollie/invoice settlement.
- **UI & Styling Constraints:**
  - High-contrast, minimalist layouts without gradients, neon accents, or oversized modals.
  - Company details on admin/portal views are read-only by default and unlock only when the explicit `Edit` button is clicked.
  - Admin Introducers form places the `← Back to introducers` button **above** the page title.
  - Admin Add-ons page uses a boxed container with top tabs (`Close protection bookings` and `Bookings with add-ons`) rather than stacked tables.
  - KvK validation enforces strictly 8 numeric digits.
