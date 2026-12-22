import Link from "next/link";
import type { ReactNode } from "react";
import { logoutIntroducer } from "./actions";

export function PortalShell({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="border-b border-[#d7dae2] bg-[#000f4d] text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div>
            <p className="font-display text-[11px] tracking-[0.18em]">ECRAM EXECS</p>
            <p className="text-sm text-white/80">{name}</p>
          </div>
          <nav className="flex flex-wrap items-center gap-4 text-sm">
            <Link href="/introducer">Dashboard</Link>
            <Link href="/introducer/invoices">Invoices</Link>
            <Link href="/introducer/profile">Profile</Link>
            <form action={logoutIntroducer}><button className="text-white/80">Sign out</button></form>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 py-8">{children}</main>
    </div>
  );
}
