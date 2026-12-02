export type Logger = (msg: string) => void;
export type Fetcher = (url: string) => Promise<Buffer | null>;

/** Fetch with retries. Returns null on HTTP 404 (file not present). */
export async function fetchBuffer(url: string, opts: { retries?: number; log?: Logger; timeoutMs?: number } = {}): Promise<Buffer | null> {
  const retries = opts.retries ?? 3;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120000);
      try {
        const res = await fetch(url, { signal: ctrl.signal });
        if (res.status === 404 || res.status === 403) return null; // S3 returns 403 for missing keys
        if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
        return Buffer.from(await res.arrayBuffer());
      } finally { clearTimeout(t); }
    } catch (e) {
      lastErr = e;
      opts.log?.(`  download attempt ${attempt}/${retries} failed for ${url}: ${(e as Error).message}`);
      if (attempt < retries) await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
  throw new Error(`Failed to download ${url}: ${(lastErr as Error)?.message ?? lastErr}`);
}
