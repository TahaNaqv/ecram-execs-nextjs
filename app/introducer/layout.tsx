import type { Metadata } from "next";
import { fontVariables } from "@/lib/fonts";
import "./portal.css";

export const metadata: Metadata = {
  title: { default: "Introducer · Ecram Execs", template: "%s · Ecram Execs" },
  robots: { index: false, follow: false },
};

export default function IntroducerRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVariables}>
      <body className="min-h-screen bg-[#f6f4ef] font-sans text-[#10224f] antialiased">{children}</body>
    </html>
  );
}
