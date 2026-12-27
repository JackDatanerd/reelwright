import type { Metadata } from "next";
import "./tokens.css";
import "./globals.css";
import { THEME_INIT_SCRIPT } from "../lib/theme";
import { missingSettings } from "../lib/config";

export const metadata: Metadata = { title: "Reelwright", description: "Captioned vertical video from talking-head footage" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        {missingSettings.length > 0 && <p className="error" role="alert">This site was built without {missingSettings.join(", ")}, so it cannot sign in or save.</p>}
        {children}
      </body>
    </html>
  );
}
