export const instant = false;

import type { Metadata } from "next";
import { Suspense } from "react";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { PageBody, PageHeader, Skeleton } from "../../../_components/ui";
import { MonthCostSection } from "../month-cost-section";

export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await adminDictionary();
  return { title: admin.vehicles.ev.title };
}

async function Heading() {
  const { admin } = await adminDictionary();
  return admin.vehicles.ev.title;
}

export default function VehicleCostsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  return (
    <PageBody>
      <PageHeader
        title={
          <Suspense fallback={<span className="inline-block h-[1em] w-48 animate-pulse rounded bg-zinc-100 align-middle" />}>
            <Heading />
          </Suspense>
        }
      />
      <Suspense fallback={<Skeleton className="mt-6 h-64" />}>
        <MonthCostSection searchParams={searchParams} />
      </Suspense>
    </PageBody>
  );
}
