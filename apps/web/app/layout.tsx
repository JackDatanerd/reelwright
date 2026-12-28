import type { Metadata, Viewport } from "next";
import "./tokens.css";
import "./globals.css";
import { THEME_INIT_SCRIPT } from "../lib/theme";
import { missingSettings } from "../lib/config";

export const metadata: Metadata = { title: "Reelwright", description: "Captioned vertical video from talking-head footage" };
// Exported, not written into <head>: otherwise Next adds a second tag of its own without viewport-fit.
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        {missingSettings.length > 0 && <p className="error" role="alert">This site was built without {missingSettings.join(", ")}, so it cannot sign in or save.</p>}
        {children}
      </body>
    </html>
  );
}
