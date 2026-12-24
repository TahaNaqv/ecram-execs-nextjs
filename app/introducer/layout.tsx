import type { Metadata } from "next";
import { fontVariables } from "@/lib/fonts";
import { siteTheme, themeColor } from "@/lib/site-theme";
import "../[locale]/site.css";

export const metadata: Metadata = {
  title: { default: "Introducer · Ecram Execs", template: "%s · Ecram Execs" },
  robots: { index: false, follow: false },
};

export const viewport = { themeColor: themeColor[siteTheme] };

export default function IntroducerRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme={siteTheme} className={`notranslate ${fontVariables}`}>
      <body className="min-h-svh bg-[#0A1638] font-sans leading-[1.6] text-[#ffffff] antialiased">
        {children}
      </body>
    </html>
  );
}
