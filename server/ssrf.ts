import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast & reserved

  return false;
}

function isPrivateOrReservedIP(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (net.isIPv4(normalized)) {
    return isPrivateOrReservedIPv4(normalized);
  }
  if (net.isIPv6(normalized)) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) {
      return true; // unique local fc00::/7
    }
    if (normalized.startsWith('::ffff:')) {
      const v4 = normalized.slice(7);
      if (net.isIPv4(v4)) {
        return isPrivateOrReservedIPv4(v4);
      }
      return true;
    }
    return false;
  }
  return true;
}

export async function validatePublicUrl(rawUrl: string): Promise<URL> {
  const trimmed = rawUrl.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('Invalid URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are allowed');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    throw new Error('Local or internal hostnames are not allowed');
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIP(hostname)) {
      throw new Error('Private or reserved IP addresses are not allowed');
    }
    return parsed;
  }

  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve domain: ${hostname}`);
  }

  if (!records || records.length === 0) {
    throw new Error(`No DNS records found for ${hostname}`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIP(record.address)) {
      throw new Error('Target domain resolves to a restricted network address');
    }
  }

  return parsed;
}

const MAX_HTML_BYTES = 1_500_000;

export async function safeFetchHtml(
  rawUrl: string,
  maxRedirects = 3
): Promise<{ finalUrl: string; status: number; html: string; blocked: boolean }> {
  let currentUrl = await validatePublicUrl(rawUrl);

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetch(currentUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(7000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,de;q=0.8',
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return { finalUrl: currentUrl.toString(), status: response.status, html: '', blocked: false };
      }
      const nextUrl = new URL(location, currentUrl);
      currentUrl = await validatePublicUrl(nextUrl.toString());
      continue;
    }

    if (response.status === 401 || response.status === 403 || response.status === 429) {
      return {
        finalUrl: currentUrl.toString(),
        status: response.status,
        html: '',
        blocked: true,
      };
    }

    if (!response.ok) {
      return {
        finalUrl: currentUrl.toString(),
        status: response.status,
        html: '',
        blocked: false,
      };
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/html') &&
      !contentType.includes('application/xhtml') &&
      !contentType.includes('text/plain') &&
      !contentType.includes('application/json') &&
      !contentType.includes('application/xml')
    ) {
      return {
        finalUrl: currentUrl.toString(),
        status: response.status,
        html: '',
        blocked: false,
      };
    }

    const reader = response.body?.getReader();
    if (!reader) {
      const text = await response.text();
      return {
        finalUrl: currentUrl.toString(),
        status: response.status,
        html: text.slice(0, MAX_HTML_BYTES),
        blocked: false,
      };
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_HTML_BYTES) {
          chunks.push(value.slice(0, value.byteLength - (totalBytes - MAX_HTML_BYTES)));
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
    }

    const combined = new Uint8Array(Math.min(totalBytes, MAX_HTML_BYTES));
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const html = new TextDecoder('utf-8', { fatal: false }).decode(combined);
    return {
      finalUrl: currentUrl.toString(),
      status: response.status,
      html,
      blocked: false,
    };
  }

  throw new Error('Too many redirects');
}
