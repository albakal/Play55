import { resolveStorePath } from './shareLink.ts';

export interface ShortenUrlResult {
  shortUrl: string;
  provider: 'already-short' | 'server' | 'is.gd' | 'da.gd';
  shortened: boolean;
}

const CACHE_STORAGE_KEY = 'omran_short_url_cache_v1';
const SHORT_THRESHOLD_CHARS = 78;

const memoryCache = new Map<string, ShortenUrlResult>();

function hashKey(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(36)}_${input.length}`;
}

function readCachedResult(longUrl: string): ShortenUrlResult | null {
  const mem = memoryCache.get(longUrl);
  if (mem) return mem;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, ShortenUrlResult>;
    const hit = parsed[hashKey(longUrl)];
    if (hit && typeof hit.shortUrl === 'string' && hit.shortUrl.startsWith('https://')) {
      memoryCache.set(longUrl, hit);
      return hit;
    }
  } catch {
    // Ignore cache parse errors
  }
  return null;
}

function writeCachedResult(longUrl: string, result: ShortenUrlResult): void {
  if (!result.shortened) return;
  memoryCache.set(longUrl, result);
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(CACHE_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, ShortenUrlResult>) : {};
    const entries = Object.entries(parsed);
    if (entries.length > 60) {
      entries.splice(0, entries.length - 50);
    }
    const next = Object.fromEntries(entries);
    next[hashKey(longUrl)] = result;
    window.localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export function isAlreadyShortUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.length <= SHORT_THRESHOLD_CHARS && !trimmed.includes('#p55')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'is.gd' ||
      host === 'da.gd' ||
      host === 'v.gd' ||
      host === 'tinyurl.com' ||
      host === 'bit.ly'
    );
  } catch {
    return false;
  }
}

export function canExternallyShortenUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local')
    ) {
      return false;
    }
    return parsed.toString().length <= 2048;
  } catch {
    return false;
  }
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}, timeoutMs = 5500): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function shortenShareUrl(
  longUrl: string,
  opts?: { serverOnline?: boolean; forceRefresh?: boolean }
): Promise<ShortenUrlResult> {
  const cleanUrl = longUrl.trim();
  if (!cleanUrl) {
    return { shortUrl: cleanUrl, provider: 'already-short', shortened: false };
  }

  if (isAlreadyShortUrl(cleanUrl)) {
    return { shortUrl: cleanUrl, provider: 'already-short', shortened: false };
  }

  if (!opts?.forceRefresh) {
    const cached = readCachedResult(cleanUrl);
    if (cached) return cached;
  }

  if (!canExternallyShortenUrl(cleanUrl)) {
    return { shortUrl: cleanUrl, provider: 'already-short', shortened: false };
  }

  if (opts?.serverOnline) {
    try {
      const res = await fetchWithTimeout(
        resolveStorePath('api/shorten'),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'OmranPlayStore',
          },
          body: JSON.stringify({ url: cleanUrl }),
        },
        6000
      );
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const data = (await res.json()) as { shortUrl?: string; provider?: string };
        if (typeof data.shortUrl === 'string' && data.shortUrl.startsWith('https://')) {
          const result: ShortenUrlResult = {
            shortUrl: data.shortUrl.trim(),
            provider: 'server',
            shortened: true,
          };
          writeCachedResult(cleanUrl, result);
          return result;
        }
      }
    } catch {
      // Fall back to direct CORS shorteners below
    }
  }

  // Primary client-side shortener: is.gd (supports CORS + preserves #hash fragment on 301 redirect)
  try {
    const res = await fetchWithTimeout(
      `https://is.gd/create.php?format=json&url=${encodeURIComponent(cleanUrl)}`,
      {},
      5500
    );
    if (res.ok) {
      const data = (await res.json()) as { shorturl?: string };
      if (typeof data.shorturl === 'string' && data.shorturl.startsWith('https://is.gd/')) {
        const result: ShortenUrlResult = {
          shortUrl: data.shorturl.trim(),
          provider: 'is.gd',
          shortened: true,
        };
        writeCachedResult(cleanUrl, result);
        return result;
      }
    }
  } catch {
    // Fall back to da.gd
  }

  // Secondary client-side shortener: da.gd (supports CORS)
  try {
    const res = await fetchWithTimeout(
      `https://da.gd/s?url=${encodeURIComponent(cleanUrl)}`,
      {},
      5500
    );
    if (res.ok) {
      const shortText = (await res.text()).trim();
      if (shortText.startsWith('https://da.gd/')) {
        const result: ShortenUrlResult = {
          shortUrl: shortText,
          provider: 'da.gd',
          shortened: true,
        };
        writeCachedResult(cleanUrl, result);
        return result;
      }
    }
  } catch {
    // Return original compact URL cleanly if offline
  }

  return { shortUrl: cleanUrl, provider: 'already-short', shortened: false };
}
