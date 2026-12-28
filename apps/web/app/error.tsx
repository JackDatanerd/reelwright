"use client";
// What is shown instead of a blank page when a screen breaks while drawing itself.
import { useEffect } from "react";

export default function ErrorScreen({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <main className="page">
      <h1>Something went wrong</h1>
      <p role="alert">This screen stopped working. What was already saved is safe; a change made in the last moment may not be.</p>
      <div className="row">
        <button onClick={reset}>Try again</button>
        <button className="secondary" onClick={() => window.location.reload()}>Reload the page</button>
        <a href="/">← Projects</a>
      </div>
    </main>
  );
}
