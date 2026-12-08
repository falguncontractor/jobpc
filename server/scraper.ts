import * as cheerio from 'cheerio';
import { safeFetchHtml } from './ssrf.ts';

export interface ScrapedPageData {
  url: string;
  finalUrl: string;
  domain: string;
  title: string;
  emails: string[];
  jobLinks: Array<{ text: string; url: string }>;
  jsonLdJobs: string[];
  textContent: string;
  careersPageChecked?: string;
}

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const IGNORED_EMAIL_DOMAINS = [
  'example.com',
  'sentry.io',
  'wixpress.com',
  'w3.org',
  'schema.org',
  'cloudflare.com',
];

const CAREER_KEYWORDS = [
  'career',
  'careers',
  'karriere',
  'job',
  'jobs',
  'stellen',
  'stellenangebote',
  'vacancies',
  'openings',
  'warehouse',
  'lager',
  'logistik',
  'logistics',
  'kommissionier',
  'packer',
  'student',
  'werkstudent',
  'minijob',
  'aushilfe',
  'apply',
  'bewerb',
  'join-us',
  'team',
];

const ATS_HOSTS = [
  'greenhouse.io',
  'lever.co',
  'workable.com',
  'personio.de',
  'personio.com',
  'softgarden.io',
  'recruitee.com',
  'smartrecruiters.com',
  'workday',
  'join.com',
  'jobvite.com',
  'bamboohr.com',
];

function extractEmails(html: string, $: cheerio.CheerioAPI): string[] {
  const found = new Set<string>();

  $('a[href^="mailto:"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const email = href.replace(/^mailto:/i, '').split('?')[0].trim().toLowerCase();
    if (email && email.includes('@')) {
      found.add(email);
    }
  });

  const textMatches = html.match(EMAIL_REGEX) || [];
  for (const raw of textMatches) {
    const email = raw.toLowerCase();
    if (
      /\.(png|jpg|jpeg|gif|svg|webp|css|js|woff|woff2|pdf)$/i.test(email) ||
      IGNORED_EMAIL_DOMAINS.some((d) => email.endsWith(`@${d}`) || email.includes(d))
    ) {
      continue;
    }
    found.add(email);
  }

  return Array.from(found).slice(0, 10);
}

function parseHtml(html: string, baseUrl: string) {
  const $ = cheerio.load(html);
  const title = $('title').first().text().trim() || $('h1').first().text().trim() || baseUrl;

  const jsonLdJobs: string[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    if (raw.includes('JobPosting') || raw.includes('jobLocation') || raw.includes('hiringOrganization')) {
      jsonLdJobs.push(raw.slice(0, 4000));
    }
  });

  const emails = extractEmails(html, $);

  const jobLinksMap = new Map<string, string>();
  const careerHubCandidates: Array<{ score: number; url: string }> = [];

  const parsedBase = new URL(baseUrl);

  $('a[href]').each((_, el) => {
    const rawHref = ($(el).attr('href') || '').trim();
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:') || rawHref.startsWith('mailto:')) {
      return;
    }
    let resolved: URL;
    try {
      resolved = new URL(rawHref, baseUrl);
    } catch {
      return;
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;

    const anchorText = $(el).text().replace(/\s+/g, ' ').trim();
    const combined = `${anchorText} ${resolved.pathname} ${resolved.search}`.toLowerCase();

    const matchedKeyword = CAREER_KEYWORDS.some((kw) => combined.includes(kw));
    const isAts = ATS_HOSTS.some((host) => resolved.hostname.toLowerCase().includes(host));

    if (matchedKeyword || isAts) {
      const cleanUrl = resolved.toString();
      if (!jobLinksMap.has(cleanUrl) && jobLinksMap.size < 45) {
        jobLinksMap.set(cleanUrl, anchorText || resolved.pathname);
      }

      // Score candidate career hub links if we are on a homepage
      let score = 0;
      if (isAts) score += 5;
      if (/\b(karriere|careers?|jobs?|stellenangebote|stellen|open-positions|vacancies)\b/i.test(combined)) {
        score += 4;
      }
      if (resolved.hostname === parsedBase.hostname || isAts) {
        score += 2;
      }
      if (cleanUrl !== baseUrl && score >= 4) {
        careerHubCandidates.push({ score, url: cleanUrl });
      }
    }
  });

  $('script, style, noscript, svg, iframe').remove();
  const textContent = $('body')
    .text()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 12000);

  careerHubCandidates.sort((a, b) => b.score - a.score);

  return {
    title,
    emails,
    jobLinks: Array.from(jobLinksMap.entries()).map(([url, text]) => ({ url, text })),
    jsonLdJobs,
    textContent,
    bestCareerSubpage: careerHubCandidates[0]?.url,
  };
}

export async function scrapeWebsiteForJobs(
  rawUrl: string
): Promise<{
  status: 'ok' | 'blocked' | 'error';
  message: string;
  data?: ScrapedPageData;
}> {
  try {
    const primary = await safeFetchHtml(rawUrl);

    if (primary.blocked) {
      return {
        status: 'blocked',
        message: `Access restricted (HTTP ${primary.status})`,
      };
    }

    if (!primary.html || primary.status >= 400) {
      return {
        status: 'error',
        message: `HTTP ${primary.status} returned empty or error page`,
      };
    }

    const parsedPrimary = parseHtml(primary.html, primary.finalUrl);
    const parsedUrl = new URL(primary.finalUrl);
    const isLikelyHomepage = parsedUrl.pathname === '/' || parsedUrl.pathname.length <= 2;

    let finalData: ScrapedPageData = {
      url: rawUrl,
      finalUrl: primary.finalUrl,
      domain: parsedUrl.hostname.replace(/^www\./, ''),
      title: parsedPrimary.title,
      emails: parsedPrimary.emails,
      jobLinks: parsedPrimary.jobLinks,
      jsonLdJobs: parsedPrimary.jsonLdJobs,
      textContent: parsedPrimary.textContent,
    };

    // If the user gave a company homepage (or a page with no JSON-LD jobs) and we found a careers hub link, follow 1 hop
    if (
      (isLikelyHomepage || parsedPrimary.jsonLdJobs.length === 0) &&
      parsedPrimary.bestCareerSubpage &&
      parsedPrimary.bestCareerSubpage !== primary.finalUrl
    ) {
      try {
        const sub = await safeFetchHtml(parsedPrimary.bestCareerSubpage);
        if (!sub.blocked && sub.html && sub.status < 400) {
          const parsedSub = parseHtml(sub.html, sub.finalUrl);
          const mergedEmails = Array.from(new Set([...parsedPrimary.emails, ...parsedSub.emails])).slice(0, 10);
          const mergedLinks = new Map<string, string>();
          for (const item of [...parsedSub.jobLinks, ...parsedPrimary.jobLinks]) {
            if (!mergedLinks.has(item.url) && mergedLinks.size < 50) {
              mergedLinks.set(item.url, item.text);
            }
          }
          finalData = {
            ...finalData,
            careersPageChecked: sub.finalUrl,
            emails: mergedEmails,
            jobLinks: Array.from(mergedLinks.entries()).map(([url, text]) => ({ url, text })),
            jsonLdJobs: [...parsedSub.jsonLdJobs, ...parsedPrimary.jsonLdJobs].slice(0, 8),
            textContent: `${parsedSub.textContent}\n\n--- Main Page ---\n${parsedPrimary.textContent.slice(0, 3500)}`.slice(
              0,
              14000
            ),
          };
        }
      } catch {
        // Keep primary page data if subpage fails
      }
    }

    return {
      status: 'ok',
      message: 'Page fetched',
      data: finalData,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to fetch site';
    return {
      status: 'error',
      message: msg,
    };
  }
}
