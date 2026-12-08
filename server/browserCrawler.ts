import type { Browser } from 'puppeteer';
import { validatePublicUrl } from './ssrf.ts';

let browserPromise: Promise<Browser> | null = null;
let lastUsedAt = 0;

async function getSharedBrowser(): Promise<Browser> {
  lastUsedAt = Date.now();
  if (browserPromise) {
    try {
      const existing = await browserPromise;
      if (existing.connected) {
        return existing;
      }
    } catch {
      browserPromise = null;
    }
  }

  const { default: puppeteer } = await import('puppeteer');
  browserPromise = puppeteer.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-blink-features=AutomationControlled',
    ],
  });

  const browser = await browserPromise;
  browser.on('disconnected', () => {
    browserPromise = null;
  });
  return browser;
}

// Periodically close idle browser after 3 minutes so memory stays lean
setInterval(() => {
  if (browserPromise && Date.now() - lastUsedAt > 180_000) {
    const closing = browserPromise;
    browserPromise = null;
    closing.then((b) => b.close().catch(() => {})).catch(() => {});
  }
}, 60_000).unref();

export interface RenderedCrawlResult {
  ok: boolean;
  finalUrl: string;
  html: string;
  capturedJsonPayloads: string[];
  iframeUrls: string[];
  error?: string;
}

export async function crawlPageWithPuppeteer(rawUrl: string): Promise<RenderedCrawlResult> {
  let targetUrl: URL;
  try {
    targetUrl = await validatePublicUrl(rawUrl);
  } catch (err) {
    return {
      ok: false,
      finalUrl: rawUrl,
      html: '',
      capturedJsonPayloads: [],
      iframeUrls: [],
      error: err instanceof Error ? err.message : 'Invalid URL',
    };
  }

  let page;
  try {
    const browser = await getSharedBrowser();
    page = await browser.newPage();

    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    );
    await page.setExtraHTTPHeaders({
      'Accept-Language': 'en-US,en;q=0.9,de;q=0.8',
    });
    await page.setViewport({ width: 1366, height: 860 });
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
    });

    const capturedJsonPayloads: string[] = [];

    await page.setRequestInterception(true);
    page.on('request', async (req) => {
      const resourceType = req.resourceType();
      if (resourceType === 'image' || resourceType === 'media' || resourceType === 'font' || resourceType === 'stylesheet') {
        await req.abort().catch(() => {});
        return;
      }
      const reqUrl = req.url();
      if (reqUrl.startsWith('http://') || reqUrl.startsWith('https://')) {
        if (resourceType === 'document' || resourceType === 'xhr' || resourceType === 'fetch') {
          try {
            await validatePublicUrl(reqUrl);
          } catch {
            await req.abort().catch(() => {});
            return;
          }
        }
      }
      await req.continue().catch(() => {});
    });

    page.on('response', async (res) => {
      try {
        const ct = (res.headers()['content-type'] || '').toLowerCase();
        if (!ct.includes('application/json') || res.status() >= 400) return;
        const urlLower = res.url().toLowerCase();
        if (
          urlLower.includes('analytics') ||
          urlLower.includes('sentry') ||
          urlLower.includes('cookie') ||
          urlLower.includes('consent') ||
          urlLower.includes('telemetry')
        ) {
          return;
        }
        const text = await res.text();
        if (
          text &&
          text.length > 80 &&
          text.length < 350_000 &&
          (text.includes('title') ||
            text.includes('job') ||
            text.includes('position') ||
            text.includes('stelle') ||
            text.includes('posting'))
        ) {
          if (capturedJsonPayloads.length < 10) {
            capturedJsonPayloads.push(text);
          }
        }
      } catch {
        // ignore unreadable response bodies
      }
    });

    await page.goto(targetUrl.toString(), {
      waitUntil: 'domcontentloaded',
      timeout: 8000,
    });

    // Wait briefly for client-side React/Vue hydration & XHR job lists
    await Promise.race([
      page.waitForNetworkIdle({ idleTime: 500, timeout: 1800 }),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]).catch(() => {});

    const finalUrl = page.url();
    const html = await page.content();
    const iframeUrls = await page
      .evaluate(() =>
        Array.from(document.querySelectorAll('iframe[src]'))
          .map((f) => (f as HTMLIFrameElement).src)
          .filter(Boolean)
      )
      .catch(() => [] as string[]);

    return {
      ok: Boolean(html),
      finalUrl,
      html: (html || '').slice(0, 1_500_000),
      capturedJsonPayloads,
      iframeUrls,
    };
  } catch (err) {
    return {
      ok: false,
      finalUrl: targetUrl.toString(),
      html: '',
      capturedJsonPayloads: [],
      iframeUrls: [],
      error: err instanceof Error ? err.message : 'Puppeteer crawl failed',
    };
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
}
