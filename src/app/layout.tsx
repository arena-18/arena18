import type { Metadata, Viewport } from "next";
import { Big_Shoulders, Big_Shoulders_Stencil, Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import { StoreGate } from "@/components/StoreGate";
import { THEME_SCRIPT } from "@/lib/theme";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });
// The brand's type: stencil capitals for the logo and page titles, the same face unbroken beside it
const stencil = Big_Shoulders_Stencil({ variable: "--font-stencil", subsets: ["latin"], weight: "900" });
const shoulders = Big_Shoulders({ variable: "--font-shoulders", subsets: ["latin"], weight: "900" });

export const metadata: Metadata = {
  title: { default: "Arena 18", template: "%s · Arena 18" },
  description: "A futures chart to trade from, a prop firm simulator and a journal.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfaf6" },
    { media: "(prefers-color-scheme: dark)", color: "#000000" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} ${stencil.variable} ${shoulders.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        {/* The theme picked in this browser, on <html> before the first paint */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="h-full">
        <StoreGate>
          <AppShell>{children}</AppShell>
        </StoreGate>
      </body>
    </html>
  );
}
