import type { Metadata, Viewport } from "next";
import PwaRegistrar from "@/components/PwaRegistrar";
import "./globals.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  themeColor: "#09090f",
};

export const metadata: Metadata = {
  title: "FretFlow × STARRY — Kessoku Guitar Studio",
  description:
    "Main gitar bareng lagu favoritmu dengan chord berjalan presisi 0 ms, diagram fretboard interaktif, dan pemisah 6 instrumen AI.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/icon-192.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "FretFlow",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id" className="dark">
      <body className="min-h-screen bg-[#09090f] font-sans text-zinc-100 antialiased selection:bg-[#ff4fa3]/30 selection:text-[#ff86c1]">
        <PwaRegistrar />
        {children}
      </body>
    </html>
  );
}
