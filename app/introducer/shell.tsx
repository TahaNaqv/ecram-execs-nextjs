import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { logoutIntroducer } from "./actions";

const navLink = "font-sans text-[12px] font-semibold tracking-[0.16em] text-slate-300 uppercase no-underline hover:text-[#ffffff]";

export function PortalShell({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="min-h-svh bg-[#0A1638] font-sans leading-[1.6] text-[#ffffff]">
      <header className="border-b border-white/15 bg-[#0A1638]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex items-center gap-3">
            <Image className="h-10 w-10" src="/assets/logo-mark.png" alt="" width={40} height={40} />
            <div>
              <p className="m-0 font-display text-[13px] tracking-[0.22em] text-[#ffffff]">ECRAM EXECS</p>
              <p className="m-0 font-sans text-[13px] text-slate-300">{name}</p>
            </div>
          </div>
          <nav className="flex flex-wrap items-center gap-4 font-sans" aria-label="Introducer portal">
            <Link href="/introducer" className={navLink}>Dashboard</Link>
            <Link href="/introducer/invoices" className={navLink}>Invoices</Link>
            <Link href="/introducer/profile" className={navLink}>Profile</Link>
            <form action={logoutIntroducer}>
              <button className="cursor-pointer border-none bg-transparent p-0 font-sans text-[12px] font-semibold tracking-[0.16em] text-slate-300 uppercase hover:text-[#ffffff]">
                Sign out
              </button>
            </form>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 py-8 font-sans">{children}</main>
    </div>
  );
}
