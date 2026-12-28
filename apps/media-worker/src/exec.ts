import { spawn } from "node:child_process";

export interface ExecResult { code: number | null; timedOut: boolean; stdout: Buffer; stderr: string }

/**
 * Run a binary with fixed args: no shell, empty environment (PATH only), hard timeout,
 * and a cap on captured output so a hostile file cannot exhaust memory through logs.
 */
export function run(bin: "ffmpeg" | "ffprobe", args: string[], opts: { timeoutMs: number; maxStdout?: number; cwd?: string; onStdout?: (text: string) => void }): Promise<ExecResult> {
  return new Promise((resolve) => {
    const maxOut = opts.maxStdout ?? 64 * 1024 * 1024;
    const child = spawn(bin, args, { shell: false, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let outLen = 0;
    let err = "";
    let timedOut = false;
    let overflow = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, opts.timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      // Someone is reading it as it comes (progress lines): nothing is kept.
      if (opts.onStdout) { opts.onStdout(d.toString("utf8")); return; }
      outLen += d.length;
      if (outLen > maxOut) { overflow = true; child.kill("SIGKILL"); return; }
      out.push(d);
    });
    // The END is kept: the line that says why it stopped comes last, after any number of complaints about frames.
    child.stderr.on("data", (d: Buffer) => { err = (err + d.toString("utf8")).slice(-8000); });
    child.on("error", () => { clearTimeout(timer); resolve({ code: -1, timedOut, stdout: Buffer.alloc(0), stderr: "spawn_error" }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: overflow ? -2 : code, timedOut, stdout: Buffer.concat(out), stderr: err });
    });
  });
}
