"use client";
// The same, for the rare case where the frame around every screen breaks. It draws the whole page itself.
import "./tokens.css";
import "./globals.css";
import ErrorScreen from "./error";

export default function GlobalError(props: { error: Error; reset: () => void }) {
  return (
    <html lang="en" data-theme="dark">
      <body><ErrorScreen {...props} /></body>
    </html>
  );
}
