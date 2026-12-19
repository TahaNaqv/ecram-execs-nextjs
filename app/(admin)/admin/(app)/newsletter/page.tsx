import type { Metadata } from "next";
import { Suspense } from "react";
import { formatTimestamp } from "@/lib/admin/format";
import { requireArea } from "@/lib/auth/session";
import { DEFAULT_LOCALE } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { contactCounts, listContacts, NEWSLETTER_PAGE_SIZE } from "@/lib/marketing/contacts";
import { newsletterService } from "@/lib/marketing/contacts";
import { siteConfig } from "@/lib/site-config";
import { PageBody, PageHeader } from "../../_components/ui";
import { NewsletterBoard, type ContactView } from "./newsletter-board";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await getDictionary(DEFAULT_LOCALE);
  return { title: `${admin.nav.newsletter ?? "Newsletter"} — Ecram Execs` };
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default function NewsletterPage(props: Props) {
  return (
    <Suspense fallback={<PageBody><div className="min-h-[40vh]" aria-busy="true" /></PageBody>}>
      <Newsletter {...props} />
    </Suspense>
  );
}

const STATUSES = ["subscribed", "unsubscribed", "suppressed"] as const;

/**
 * The newsletter list (the client, 27 Nov 2026): who agreed to receive news and offers, from a booking's tick or a
 * corporate sign-up (lib/marketing/contacts.ts), kept in step with Brevo (or Mailchimp) when it is connected.
 */
async function Newsletter({ searchParams }: Props) {
  await requireArea("/admin/newsletter");
  const params = await searchParams;
  const status = STATUSES.find((value) => value === params.status) ?? undefined;
  const q = typeof params.q === "string" ? params.q.slice(0, 100) : "";
  const rawPage = typeof params.page === "string" ? Number(params.page) : 1;
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const [{ rows, total }, counts] = await Promise.all([listContacts({ status, q, page }), contactCounts()]);
  const pages = Math.max(1, Math.ceil(total / NEWSLETTER_PAGE_SIZE));
  const safePage = Math.min(page, pages);
  const contacts: ContactView[] = rows.map((row) => ({
    id: row.id,
    email: row.email,
    name: row.name,
    source: row.source,
    sourceRef: row.sourceRef,
    status: row.status,
    consentedAt: row.consentedAt ? formatTimestamp(row.consentedAt) : null,
    changedAt: formatTimestamp(row.updatedAt),
    syncPending: row.syncPending,
    syncError: row.syncError,
  }));
  const from = total === 0 ? 0 : (safePage - 1) * NEWSLETTER_PAGE_SIZE + 1;
  const to = Math.min(total, safePage * NEWSLETTER_PAGE_SIZE);
  return (
    <PageBody>
      <PageHeader
        title="Newsletter"
        description={`Everyone who agreed to receive news and offers. To be removed, a client emails ${siteConfig.contact.email}; mark them “Removed” here and they are never added again.`}
      />
      <NewsletterBoard
        contacts={contacts}
        counts={counts}
        status={status ?? null}
        q={q}
        service={newsletterService()}
        page={safePage}
        pages={pages}
        from={from}
        to={to}
        total={total}
      />
    </PageBody>
  );
}
