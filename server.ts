import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { fetchGamesMapDirectory } from './server/gamesmap.ts';
import {
  extractJobsFromScrapedPage,
  fallbackSiteGoogleSearch,
  searchJobsWithGoogle,
} from './server/gemini.ts';
import {
  extractSmartJobsFromScrapedPage,
  scrapeWebsiteForJobs,
} from './server/scraper.ts';
import { buildJobsXlsxBuffer } from './server/xlsx.ts';
import type { JobListing, SearchCriteria, SiteScanResult } from './src/types/job.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '5mb' }));

function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY')) {
    return { status: 500, message: raw };
  }
  // Never emit HTTP 403, 502, 503, or 504 on /api/* because the nginx proxy has
  // proxy_intercept_errors on and replaces those codes with HTML pages.
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID') || raw.includes('403')) {
    return {
      status: 401,
      message:
        'Gemini API key error (invalid or unauthorized). Please check your GEMINI_API_KEY in Settings > Secrets or .env.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'API rate limit reached (429). Please wait a few seconds and retry.',
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE')) {
    return {
      status: 429,
      message: 'Gemini model is temporarily busy. Please retry in a few seconds.',
    };
  }
  return {
    status: 500,
    message: raw || 'Unexpected server error while processing request.',
  };
}

function parseCriteria(raw: unknown): SearchCriteria {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const jobTypeRaw = typeof obj.jobType === 'string' ? obj.jobType : 'all';
  const validJobTypes = ['all', 'student_parttime', 'minijob', 'fulltime'];
  return {
    keywords:
      typeof obj.keywords === 'string' && obj.keywords.trim()
        ? obj.keywords.trim().slice(0, 300)
        : 'Warehouse, Logistics, Lagerhelfer',
    location:
      typeof obj.location === 'string' && obj.location.trim()
        ? obj.location.trim().slice(0, 120)
        : 'Berlin',
    candidateProfile:
      typeof obj.candidateProfile === 'string'
        ? obj.candidateProfile.trim().slice(0, 400)
        : 'Student, English or German A2 level',
    jobType: (validJobTypes.includes(jobTypeRaw)
      ? jobTypeRaw
      : 'all') as SearchCriteria['jobType'],
  };
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    hasApiKey: Boolean(process.env.GEMINI_API_KEY),
  });
});

app.get('/api/directories/gamesmap', async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === '1';
    const data = await fetchGamesMapDirectory(forceRefresh);
    res.json(data);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch gamesmap.de directory';
    res.status(500).json({ error: message });
  }
});

app.post('/api/search/google', async (req, res) => {
  try {
    const criteria = parseCriteria(req.body?.criteria);
    const rawHints: unknown[] = Array.isArray(req.body?.siteHints) ? req.body.siteHints : [];
    const siteHints = rawHints
      .filter((u): u is string => typeof u === 'string')
      .map((u) => u.trim())
      .filter(Boolean)
      .slice(0, 200);
    const result = await searchJobsWithGoogle(criteria, siteHints);
    res.json(result);
  } catch (err) {
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post('/api/search/scan-batch', async (req, res) => {
  try {
    const rawUrls: unknown[] = Array.isArray(req.body?.urls) ? req.body.urls : [];
    const urls: string[] = rawUrls
      .filter((u): u is string => typeof u === 'string')
      .map((u) => u.trim())
      .filter(Boolean)
      .slice(0, 10);

    if (urls.length === 0) {
      res.status(400).json({ error: 'Provide at least 1 valid URL to scan.' });
      return;
    }

    const criteria = parseCriteria(req.body?.criteria);
    const useGoogleFallback = Boolean(req.body?.useGoogleFallbackForBlocked ?? true);

    const scrapedBatch = await runWithConcurrency(urls, 4, async (url: string) => ({
      url,
      scraped: await scrapeWebsiteForJobs(url),
    }));

    let batchRateLimited = false;

    const results: SiteScanResult[] = await runWithConcurrency(
      scrapedBatch,
      1,
      async ({ url, scraped }) => {
        if (scraped.status === 'ok' && scraped.data) {
          const data = scraped.data;
          const now = new Date().toISOString();

          // 1. Instant smart extraction: JSON-LD, Greenhouse/Lever/Personio/Recruitee/Workable APIs, Puppeteer XHR/DOM & filtered HTML
          const smart = await extractSmartJobsFromScrapedPage(
            data,
            criteria.keywords,
            criteria.location
          );
          if (smart.jobs.length > 0) {
            const jobs: JobListing[] = smart.jobs.map((item) => ({
              id: crypto.randomUUID(),
              ...item,
              sourceType: 'website_scan',
              sourceUrl: data.careersPageChecked || data.finalUrl,
              foundAt: now,
            }));
            return {
              url,
              status: 'ok',
              message: `Extracted ${jobs.length} job${jobs.length === 1 ? '' : 's'} via ${smart.method}`,
              jobsFound: jobs.length,
              jobs,
              careersPageChecked: data.careersPageChecked,
            };
          }

          // 2. Semantic Gemini extraction if direct code/ATS/Puppeteer extraction found 0
          if (!batchRateLimited) {
            try {
              let jobs = await extractJobsFromScrapedPage(data, criteria);

              if (
                jobs.length === 0 &&
                useGoogleFallback &&
                data.textContent.length < 450
              ) {
                const fallbackJobs = await fallbackSiteGoogleSearch(url, criteria);
                if (fallbackJobs.length > 0) {
                  jobs = fallbackJobs;
                  return {
                    url,
                    status: 'ok',
                    message: `Found ${jobs.length} via Google site index (JS-rendered page)`,
                    jobsFound: jobs.length,
                    jobs,
                    careersPageChecked: data.careersPageChecked,
                  };
                }
              }

              return {
                url,
                status: jobs.length > 0 ? 'ok' : 'no_jobs',
                message:
                  jobs.length > 0
                    ? `Extracted ${jobs.length} matching job${jobs.length === 1 ? '' : 's'}`
                    : data.usedPuppeteer
                      ? 'Rendered with Puppeteer — no matching openings found'
                      : 'Scanned page — no matching openings found',
                jobsFound: jobs.length,
                jobs,
                careersPageChecked: data.careersPageChecked,
              };
            } catch (err) {
              const formatted = formatGeminiError(err);
              if (formatted.status === 429) {
                batchRateLimited = true;
              }
              return {
                url,
                status: 'no_jobs',
                message: `${data.usedPuppeteer ? 'Puppeteer' : 'HTML'} scanned (AI busy: ${formatted.message})`,
                jobsFound: 0,
                jobs: [],
                careersPageChecked: data.careersPageChecked,
              };
            }
          }

          return {
            url,
            status: 'no_jobs',
            message: data.usedPuppeteer
              ? 'Rendered with Puppeteer — 0 matching openings found'
              : 'Scanned HTML/ATS — 0 matching openings found',
            jobsFound: 0,
            jobs: [],
            careersPageChecked: data.careersPageChecked,
          };
        }

        const isHttpPageError =
          scraped.status === 'error' && scraped.message.startsWith('HTTP ');

        if ((scraped.status === 'blocked' || isHttpPageError) && useGoogleFallback && !batchRateLimited) {
          try {
            const fallbackJobs = await fallbackSiteGoogleSearch(url, criteria);
            if (fallbackJobs.length > 0) {
              return {
                url,
                status: 'ok',
                message: `Direct fetch returned ${scraped.message}; found ${fallbackJobs.length} via Google index`,
                jobsFound: fallbackJobs.length,
                jobs: fallbackJobs,
              };
            }
            return {
              url,
              status: scraped.status === 'blocked' ? 'blocked' : 'no_jobs',
              message: `${scraped.message} (checked Google site index: 0 matches)`,
              jobsFound: 0,
              jobs: [],
            };
          } catch (err) {
            const formatted = formatGeminiError(err);
            if (formatted.status === 429 || formatted.status === 503) {
              batchRateLimited = true;
            }
            return {
              url,
              status: scraped.status === 'blocked' ? 'blocked' : 'error',
              message: `${scraped.message}; fallback failed: ${formatted.message}`,
              jobsFound: 0,
              jobs: [],
            };
          }
        }

        return {
          url,
          status: scraped.status === 'blocked' ? 'blocked' : 'error',
          message: scraped.message,
          jobsFound: 0,
          jobs: [],
        };
      }
    );

    const jobs = results.flatMap((r) => r.jobs);
    res.json({ results, jobs });
  } catch (err) {
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post('/api/export/xlsx', (req, res) => {
  try {
    const jobs: JobListing[] = Array.isArray(req.body?.jobs) ? req.body.jobs : [];
    if (jobs.length === 0) {
      res.status(400).json({ error: 'No jobs provided to export.' });
      return;
    }

    const buffer = buildJobsXlsxBuffer(jobs);
    const filename = `scoutsheet-jobs-${new Date().toISOString().slice(0, 10)}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to build Excel file';
    res.status(500).json({ error: message });
  }
});

async function startServer() {
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  // Ensure unmatched /api/* routes always return JSON rather than falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use(
    '/api',
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  );

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`ScoutSheet server running at http://localhost:${port}`);
  });
}

startServer();
