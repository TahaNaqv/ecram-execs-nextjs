import { connection } from "next/server";
import { NextRequest, NextResponse } from "next/server";
import { desc, eq, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { formatEuro } from "@/lib/admin/format";
import { buildBookingReceipt, type ReceiptBooking } from "@/lib/admin/financial-receipt";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";

const NO_CACHE_HEADERS = {
  "Cache-Control": "private, no-cache, no-store, must-revalidate",
  "X-Robots-Tag": "noindex",
};

export async function GET(request: NextRequest) {
  await connection();
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim() || "mock_mb_12345";
    const wantPdf = searchParams.get("pdf") === "1" || searchParams.get("format") === "pdf" || searchParams.get("download") === "1";

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

    // 1. Look up invoice by moneybirdId, reference, number, or internal id
    let invoice = null;
    try {
      const invoiceCond = isUuid
        ? or(
            eq(schema.moneybirdInvoices.id, id),
            eq(schema.moneybirdInvoices.moneybirdId, id),
            eq(schema.moneybirdInvoices.reference, id),
            eq(schema.moneybirdInvoices.number, id),
          )
        : or(
            eq(schema.moneybirdInvoices.moneybirdId, id),
            eq(schema.moneybirdInvoices.reference, id),
            eq(schema.moneybirdInvoices.number, id),
          );

      const [found] = await db
        .select()
        .from(schema.moneybirdInvoices)
        .where(invoiceCond)
        .limit(1);
      invoice = found ?? null;
    } catch (dbErr) {
      console.warn("[mock/moneybird/invoice] could not query invoices table", dbErr);
    }

    // 2. Look up booking details
    let booking: typeof schema.quoteRequests.$inferSelect | null = null;
    if (invoice?.requestId) {
      const isReqUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(invoice.requestId);
      if (isReqUuid) {
        try {
          const [found] = await db
            .select()
            .from(schema.quoteRequests)
            .where(eq(schema.quoteRequests.id, invoice.requestId))
            .limit(1);
          booking = found ?? null;
        } catch (dbErr) {
          console.warn("[mock/moneybird/invoice] could not query booking by requestId", dbErr);
        }
      }
    }

    if (!booking) {
      try {
        const bookingCond = isUuid
          ? or(eq(schema.quoteRequests.id, id), eq(schema.quoteRequests.reference, id))
          : eq(schema.quoteRequests.reference, id);

        const [byRefOrId] = await db
          .select()
          .from(schema.quoteRequests)
          .where(bookingCond)
          .limit(1);
        booking = byRefOrId ?? null;
      } catch {
        // ignore
      }
    }

    if (!booking) {
      try {
        const [latest] = await db
          .select()
          .from(schema.quoteRequests)
          .orderBy(desc(schema.quoteRequests.createdAt))
          .limit(1);
        booking = latest ?? null;
      } catch {
        // ignore
      }
    }

    // 3. Fallback mock values if DB has no booking
    const fallbackBooking = {
      id: "00000000-0000-0000-0000-000000000001",
      reference: "EE-ABC123",
      createdAt: new Date(),
      updatedAt: new Date(),
      status: "confirmed",
      service: "hourly",
      collection: "Amsterdam Airport Schiphol (AMS)",
      destination: null,
      destinations: null,
      destinationWaits: null,
      pickupAt: new Date(Date.now() + 86400000).toISOString(),
      returnAt: null,
      durationHours: 2,
      passengers: 2,
      luggage: 2,
      handLuggage: 2,
      vehicle: "audi",
      vehicleCount: 1,
      vehicles: [{ key: "audi", count: 1 }],
      flightNumber: null,
      notes: null,
      name: "Valued Client",
      email: "client@example.com",
      phone: "+31 6 12345678",
      passengerName: null,
      passengerPhone: null,
      quotedAmount: "178.63",
      priceEstimate: {
        version: "2027-01",
        segment: "public",
        exact: true,
        legs: [],
        rides: 15000,
        vat: 1350,
        fee: 1250,
        feeVat: 263,
        extras: [],
        extrasVat: 0,
        total: 17863,
      },
      locale: "en",
      paymentPlan: null,
      corporateContactId: null,
      entity: null,
      itinerary: null,
    } as unknown as typeof schema.quoteRequests.$inferSelect;

    const effectiveBooking = booking ?? fallbackBooking;
    const isDutch = effectiveBooking.locale === "nl";
    const receiptLocale: Locale = isDutch ? "nl" : "en";

    // 4. Return PDF directly if requested
    if (wantPdf) {
      const dict = await getDictionary(receiptLocale);
      const receiptInput: ReceiptBooking = {
        reference: effectiveBooking.reference,
        name: effectiveBooking.name,
        email: effectiveBooking.email,
        phone: effectiveBooking.phone,
        collection: effectiveBooking.collection,
        destination: effectiveBooking.destination,
        destinations: effectiveBooking.destinations,
        pickupAt: effectiveBooking.pickupAt,
        createdAt: effectiveBooking.createdAt,
        vehicle: effectiveBooking.vehicle,
        vehicles: effectiveBooking.vehicles,
        quotedAmount: effectiveBooking.quotedAmount,
        priceEstimate: effectiveBooking.priceEstimate,
        service: effectiveBooking.service,
        durationHours: effectiveBooking.durationHours,
        entity: effectiveBooking.entity,
        itinerary: effectiveBooking.itinerary,
        passengers: effectiveBooking.passengers,
        luggage: effectiveBooking.luggage,
        handLuggage: effectiveBooking.handLuggage,
      };

      const pdfBytes = buildBookingReceipt(
        receiptInput,
        {
          status: dict.admin.statuses[effectiveBooking.status] ?? effectiveBooking.status,
          service: dict.services[effectiveBooking.service] ?? effectiveBooking.service,
          hourly: dict.admin.requestDetail.durationValue,
          net: dict.admin.financials.receiptNet,
          vatLow: dict.booking.priceVat,
          vatHigh: dict.booking.priceVatHigh,
          words: {
            receiptRides: dict.booking.receiptRides,
            receiptKm: dict.booking.receiptKm,
            priceServiceFee: dict.booking.priceServiceFee,
            priceVat: dict.booking.priceVat,
            priceVatHigh: dict.booking.priceVatHigh,
            priceFeeVat: dict.booking.priceFeeVat,
          },
          extras: dict.addOns,
          stopLabel: dict.booking.stopLabel,
          bookingWords: {
            guestOne: dict.booking.guestOne,
            guestMany: dict.booking.guestMany,
            bagOne: dict.booking.bagOne,
            bagMany: dict.booking.bagMany,
            bagSplit: dict.booking.bagSplit,
          },
        },
        receiptLocale,
      );

      const safeRef = effectiveBooking.reference.replace(/[^A-Za-z0-9-]/g, "") || "receipt";
      return new Response(Buffer.from(pdfBytes), {
        status: 200,
        headers: {
          ...NO_CACHE_HEADERS,
          "Content-Type": "application/pdf",
          "Content-Disposition": `inline; filename="ecram-execs-${safeRef}.pdf"`,
        },
      });
    }

    // 5. Build Moneybird live view replica data
    // Full invoice total (never unpaid remaining): line + Total use this; Total due uses unpaid when set.
    // Prefer the booking's full price for the main invoice — older mock sends stored a hardcoded €178.63.
    const estimateCents =
      effectiveBooking.priceEstimate && typeof (effectiveBooking.priceEstimate as { total?: unknown }).total === "number"
        ? Math.round(Number((effectiveBooking.priceEstimate as { total: number }).total))
        : 0;
    const quotedCents = effectiveBooking.quotedAmount ? Math.round(Number(effectiveBooking.quotedAmount) * 100) : 0;
    const bookingCents = quotedCents || estimateCents;
    const stored = typeof invoice?.totalCents === "number" && invoice.totalCents > 0 ? invoice.totalCents : 0;
    const refKey = `${invoice?.reference ?? ""} ${invoice?.number ?? ""} ${effectiveBooking.reference ?? ""}`;
    const partialInvoice = /-(FEE|CP\d+)\b/i.test(refKey);
    const invoiceTotalCents = partialInvoice && stored > 0 ? stored : bookingCents || stored || 0;
    const unpaidRaw = typeof invoice?.unpaidCents === "number" && invoice.unpaidCents >= 0 ? invoice.unpaidCents : null;
    // If unpaid was the old mock demo total but the booking is larger, treat the full amount as still due
    const unpaid =
      unpaidRaw != null && !(unpaidRaw === stored && bookingCents > stored && !partialInvoice) ? unpaidRaw : invoiceTotalCents;
    const dueCents = Math.min(Math.max(0, unpaid), invoiceTotalCents);
    const invoiceNumber = (invoice?.number || effectiveBooking.reference || "2026-0019").trim();
    const totalFormatted = formatEuro((invoiceTotalCents / 100).toFixed(2));
    const dueFormatted = formatEuro((dueCents / 100).toFixed(2));
    const clientName = effectiveBooking.name || "Valued Client";
    const clientEmail = effectiveBooking.email || "guest@example.com";
    const reference = effectiveBooking.reference;
    const downloadPdfUrl = `/api/mock/moneybird/invoice?id=${encodeURIComponent(id)}&pdf=1`;
    const backUrl = booking?.id ? `/admin/requests/${booking.id}` : "/admin";

    const labels = isDutch
      ? {
          allInvoices: "Alle facturen",
          download: "Downloaden",
          invoice: "Factuur",
          expiresIn: "Vervalt over 30 dagen",
          enterAccessCode: "Voer de toegangscode in om de factuur te bekijken.",
          receivedByEmail: "Factuur per e-mail ontvangen?",
          accessCodeHelp: "U vindt de toegangscode in de e-mail van de persoon die u de factuur heeft gestuurd.",
          revealButton: "Of klik hier om factuur direct te ontgrendelen",
          billedTo: "Gefactureerd aan",
          date: "Factuurdatum",
          due: "Vervaldatum",
          description: "Omschrijving",
          vat: "Btw",
          amount: "Bedrag",
          total: "Totaal",
          totalDue: "Totaal te betalen",
          terms: `We verzoeken u vriendelijk het bovenstaande bedrag van ${dueFormatted} voor de vervaldatum te voldoen op onze bankrekening onder vermelding van de omschrijving ${invoiceNumber}. Voor vragen kunt u contact opnemen per e-mail.`,
        }
      : {
          allInvoices: "All invoices",
          download: "Download",
          invoice: "Invoice",
          expiresIn: "Expires in 30 days",
          enterAccessCode: "Enter the access code to view the invoice.",
          receivedByEmail: "Received the invoice by email?",
          accessCodeHelp: "You can find the access code in the email from the person who sent you the invoice.",
          revealButton: "Or click here to unlock and view full invoice",
          billedTo: "Billed to",
          date: "Invoice date",
          due: "Due date",
          description: "Description",
          vat: "VAT",
          amount: "Amount",
          total: "Total",
          totalDue: "Total due",
          terms: `We kindly request you to pay the amount of ${dueFormatted} before the due date to our bank account stating reference ${invoiceNumber}. For questions, please contact us by email.`,
        };

    const html = `<!DOCTYPE html>
<html lang="${isDutch ? "nl" : "en"}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${labels.invoice} ${invoiceNumber} · Moneybird</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background-color: #f3f4f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      color: #111827;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }

    /* Top Navigation Bar */
    .top-nav {
      max-width: 1140px;
      width: 100%;
      margin: 0 auto;
      padding: 16px 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .back-link {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 14px;
      font-weight: 500;
      color: #374151;
      text-decoration: none;
      transition: color 0.15s ease;
    }
    .back-link:hover { color: #111827; }
    .download-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 16px;
      background: #ffffff;
      border: 1px solid #d1d5db;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 500;
      color: #374151;
      text-decoration: none;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .download-btn:hover {
      background: #f9fafb;
      border-color: #9ca3af;
    }

    /* Main Container */
    .main-container {
      max-width: 820px;
      width: 100%;
      margin: 0 auto;
      padding: 12px 24px 60px 24px;
      display: block;
    }

    /* Left: Invoice Paper Card */
    .invoice-card {
      background: #ffffff;
      border-radius: 14px;
      box-shadow: 0 4px 20px -2px rgba(0, 0, 0, 0.05), 0 2px 6px -1px rgba(0, 0, 0, 0.04);
      border: 1px solid #e5e7eb;
      padding: 44px;
      position: relative;
      overflow: hidden;
    }
    .invoice-header {
      display: flex;
      justify-content: flex-end;
      align-items: flex-start;
      margin-bottom: 28px;
    }
    .invoice-header-meta {
      text-align: right;
    }
    .invoice-title {
      font-size: 22px;
      font-weight: 700;
      color: #111827;
      letter-spacing: -0.01em;
    }
    .expires-badge {
      display: inline-block;
      margin-top: 6px;
      background: #935a16;
      color: #ffffff;
      font-size: 11px;
      font-weight: 600;
      padding: 4px 12px;
      border-radius: 9999px;
      letter-spacing: 0.02em;
    }

    /* Blurred background placeholder lines */
    .placeholder-lines {
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin-bottom: 24px;
      opacity: 0.35;
      filter: blur(1px);
    }
    .placeholder-bar {
      height: 16px;
      background: #9ca3af;
      border-radius: 4px;
    }

    /* Access Code Box */
    .access-box {
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 32px;
      background: #ffffff;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.03);
      margin-bottom: 24px;
      transition: all 0.3s ease;
    }
    .access-box.unlocked {
      display: none;
    }
    .access-title {
      font-size: 22px;
      font-weight: 700;
      color: #111827;
      letter-spacing: -0.01em;
      line-height: 1.3;
      margin-bottom: 24px;
    }
    .code-inputs {
      display: flex;
      gap: 12px;
      margin-bottom: 24px;
    }
    .code-digit {
      width: 52px;
      height: 52px;
      border: 1px solid #d1d5db;
      border-radius: 8px;
      font-size: 24px;
      font-weight: 600;
      text-align: center;
      color: #111827;
      outline: none;
      transition: all 0.15s ease;
      background: #ffffff;
    }
    .code-digit:focus {
      border-color: #2563eb;
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
    }
    .access-help {
      font-size: 14px;
      line-height: 1.5;
      color: #4b5563;
    }
    .access-help strong {
      display: block;
      color: #111827;
      margin-bottom: 4px;
    }
    .quick-unlock-btn {
      display: inline-block;
      margin-top: 14px;
      font-size: 13px;
      color: #2563eb;
      text-decoration: underline;
      cursor: pointer;
      background: none;
      border: none;
      padding: 0;
    }

    /* Invoice Content Details (revealed) */
    .invoice-details {
      display: none;
    }
    .invoice-details.active {
      display: block;
      animation: fadeIn 0.3s ease-in-out;
    }
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .party-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 24px;
      padding-bottom: 24px;
      border-bottom: 1px solid #e5e7eb;
      margin-bottom: 28px;
    }
    .party-col h4 {
      font-size: 12px;
      font-weight: 600;
      color: #6b7280;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      margin-bottom: 6px;
    }
    .party-col p {
      font-size: 14px;
      line-height: 1.5;
      color: #1f2937;
    }
    .meta-row {
      display: flex;
      justify-content: space-between;
      font-size: 13px;
      color: #4b5563;
      padding: 3px 0;
    }
    .meta-row strong { color: #111827; }
    .items-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 24px;
    }
    .items-table th {
      text-align: left;
      font-size: 12px;
      font-weight: 600;
      color: #6b7280;
      padding: 10px 0;
      border-bottom: 1px solid #e5e7eb;
    }
    .items-table td {
      padding: 14px 0;
      border-bottom: 1px solid #f3f4f6;
      font-size: 14px;
      color: #1f2937;
    }
    .items-table .num { text-align: right; }
    .totals-box {
      margin-left: auto;
      width: 260px;
      border-top: 2px solid #111827;
      padding-top: 12px;
    }
    .total-row {
      display: flex;
      justify-content: space-between;
      font-size: 14px;
      padding: 4px 0;
      color: #4b5563;
    }
    .total-row.grand {
      font-size: 16px;
      font-weight: 700;
      color: #111827;
      border-top: 1px solid #e5e7eb;
      margin-top: 8px;
      padding-top: 8px;
    }
    .terms-text {
      margin-top: 24px;
      padding: 14px 16px;
      background: #f9fafb;
      border-radius: 8px;
      font-size: 13px;
      color: #4b5563;
      line-height: 1.5;
      border: 1px solid #f3f4f6;
    }

  </style>
</head>
<body>
  <!-- Top Bar -->
  <div class="top-nav">
    <a href="${backUrl}" class="back-link">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13L5 8l5-5"/></svg>
      <span>${labels.allInvoices}</span>
    </a>
    <a href="${downloadPdfUrl}" target="_blank" class="download-btn">
      <span>${labels.download}</span>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6l4 4 4-4"/></svg>
    </a>
  </div>

  <!-- Main 2-Column Grid -->
  <div class="main-container">
    <!-- Left: Invoice Sheet -->
    <div class="invoice-card">
      <div class="invoice-header">
        <div class="invoice-header-meta">
          <div class="invoice-title">${labels.invoice} ${invoiceNumber}</div>
          <div class="expires-badge">${labels.expiresIn}</div>
        </div>
      </div>

      <!-- Access Code Box (As shown in screenshot) -->
      <div id="access-box" class="access-box">
        <div class="access-title">${labels.enterAccessCode}</div>
        <div class="code-inputs">
          <input type="text" maxlength="1" class="code-digit" autofocus />
          <input type="text" maxlength="1" class="code-digit" />
          <input type="text" maxlength="1" class="code-digit" />
          <input type="text" maxlength="1" class="code-digit" />
          <input type="text" maxlength="1" class="code-digit" />
        </div>
        <div class="access-help">
          <strong>${labels.receivedByEmail}</strong>
          ${labels.accessCodeHelp}
        </div>
        <button type="button" class="quick-unlock-btn" onclick="unlockInvoice()">${labels.revealButton}</button>
      </div>

      <!-- Invoice Details (Revealed on access code or click) -->
      <div id="invoice-details" class="invoice-details">
        <div class="party-grid">
          <div class="party-col">
            <h4>Ecram Execs B.V.</h4>
            <p>Keizersgracht 482<br>1016 GD Amsterdam<br>KvK: 87654321<br>BTW: NL876543210B01</p>
          </div>
          <div class="party-col">
            <h4>${labels.billedTo}</h4>
            <p><strong>${clientName}</strong><br>${clientEmail}<br>${effectiveBooking.phone || ""}</p>
          </div>
        </div>

        <div style="margin-bottom: 24px;">
          <div class="meta-row"><span>${labels.invoice}:</span> <strong>${invoiceNumber}</strong></div>
          <div class="meta-row"><span>${labels.date}:</span> <strong>${new Date().toLocaleDateString(isDutch ? "nl-NL" : "en-GB")}</strong></div>
          <div class="meta-row"><span>${labels.due}:</span> <strong>${new Date(Date.now() + 30 * 86400000).toLocaleDateString(isDutch ? "nl-NL" : "en-GB")}</strong></div>
          <div class="meta-row"><span>Reference:</span> <strong>${reference}</strong></div>
        </div>

        <table class="items-table">
          <thead>
            <tr>
              <th>${labels.description}</th>
              <th class="num">${labels.vat}</th>
              <th class="num">${labels.amount}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <strong>Executive Chauffeur Service</strong>
                <div style="font-size: 12px; color: #6b7280; margin-top: 2px;">
                  ${effectiveBooking.collection || "Amsterdam"} → ${effectiveBooking.destination || (effectiveBooking.durationHours ? `${effectiveBooking.durationHours} hours as directed` : "Destination")} · Audi E-Tron GT
                </div>
              </td>
              <td class="num">9%</td>
              <td class="num">${totalFormatted}</td>
            </tr>
          </tbody>
        </table>

        <div class="totals-box">
          <div class="total-row"><span>${labels.total}:</span> <span>${totalFormatted}</span></div>
          <div class="total-row grand"><span>${labels.totalDue}:</span> <span>${dueFormatted}</span></div>
        </div>

        <div class="terms-text">
          ${labels.terms}
        </div>
      </div>
    </div>
  </div>

  <script>
    function unlockInvoice() {
      const box = document.getElementById('access-box');
      const details = document.getElementById('invoice-details');
      if (box) box.style.display = 'none';
      if (details) details.classList.add('active');
    }

    // Auto-advance digit inputs
    const inputs = document.querySelectorAll('.code-digit');
    inputs.forEach((input, index) => {
      input.addEventListener('input', (e) => {
        if (input.value && index < inputs.length - 1) {
          inputs[index + 1].focus();
        }
        const code = Array.from(inputs).map(i => i.value).join('');
        if (code.length === 5) {
          unlockInvoice();
        }
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !input.value && index > 0) {
          inputs[index - 1].focus();
        }
      });
    });

  </script>
</body>
</html>`;

    return new NextResponse(html, {
      status: 200,
      headers: {
        ...NO_CACHE_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "digest" in err && (err as { digest: string }).digest === "NEXT_PRERENDER_INTERRUPTED") {
      throw err;
    }
    console.error("[mock/moneybird/invoice] unhandled error", err);
    return new NextResponse("<!DOCTYPE html><html><body><h2>Moneybird Preview</h2><p>Mock invoice available.</p></body></html>", {
      status: 200,
      headers: { ...NO_CACHE_HEADERS, "Content-Type": "text/html; charset=utf-8" },
    });
  }
}
