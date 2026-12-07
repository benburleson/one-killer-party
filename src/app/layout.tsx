import type { Metadata } from "next";
import type { ReactNode } from "react";
import { GeistSans as geistSans } from "geist/font/sans";
import { GeistMono as geistMono } from "geist/font/mono";
import { Suspense } from "react";
import { HydrationMarker } from "./hydration-marker";
import { Telemetry } from "./telemetry";
import "./globals.css";

const title = "One Killer Party";
const description =
  "Host an unforgettable murder mystery party. Bring your guests together for a night of secrets, suspects, and surprises.";

export const metadata: Metadata = {
  metadataBase: new URL("https://app.onekillerparty.com"),
  title,
  description,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    url: "/",
    siteName: title,
    title,
    description,
  },
  twitter: {
    card: "summary",
    title,
    description,
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {children}
        <HydrationMarker />
        <Suspense fallback={null}><Telemetry /></Suspense>
      </body>
    </html>
  );
}
