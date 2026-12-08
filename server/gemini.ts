import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import type { GroundingSource, JobListing, SearchCriteria } from '../src/types/job.ts';
import type { ScrapedPageData } from './scraper.ts';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add it in Settings > Secrets or your local .env file.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function callWithRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('high demand');
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
  }
  throw lastError;
}

function sanitizeHttpUrl(url: string | undefined, fallback = ''): string {
  if (!url) return fallback;
  const trimmed = url.trim();
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function sanitizeEmail(email: string | undefined): string {
  if (!email) return '';
  const trimmed = email.trim().toLowerCase();
  if (/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(trimmed)) {
    return trimmed;
  }
  return '';
}

const JOB_ARRAY_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      companyName: {
        type: Type.STRING,
        description: 'Official name of the hiring company or logistics employer.',
      },
      website: {
        type: Type.STRING,
        description: 'Company main website URL (https://...).',
      },
      jobName: {
        type: Type.STRING,
        description: 'Exact job title.',
      },
      applyEmail: {
        type: Type.STRING,
        description:
          'Application or recruiting email address if explicitly available; otherwise empty string "".',
      },
      applyLink: {
        type: Type.STRING,
        description: 'Direct URL to view or apply for this job posting.',
      },
      location: {
        type: Type.STRING,
        description: 'City or district (e.g., Berlin, Berlin-Neukölln, Potsdam/Berlin area).',
      },
      languageFit: {
        type: Type.STRING,
        description:
          'Language requirement fit: e.g. "English OK", "German A2", "English / German A2", "German B1+", or "Unspecified".',
      },
      jobDetails: {
        type: Type.STRING,
        description:
          'Concise 1-3 sentence summary including shift/hours, student/part-time/minijob suitability, pay if stated, and language/key requirements.',
      },
    },
    required: [
      'companyName',
      'website',
      'jobName',
      'applyEmail',
      'applyLink',
      'location',
      'languageFit',
      'jobDetails',
    ],
  },
};

interface RawExtractedJob {
  companyName?: string;
  website?: string;
  jobName?: string;
  applyEmail?: string;
  applyLink?: string;
  location?: string;
  languageFit?: string;
  jobDetails?: string;
}

function mapRawJobs(
  items: RawExtractedJob[],
  sourceType: JobListing['sourceType'],
  defaultSourceUrl: string
): JobListing[] {
  const now = new Date().toISOString();
  const results: JobListing[] = [];

  for (const item of items) {
    const jobName = (item.jobName || '').trim();
    const companyName = (item.companyName || '').trim();
    if (!jobName || !companyName) continue;

    const website = sanitizeHttpUrl(item.website, sanitizeHttpUrl(defaultSourceUrl));
    const applyLink = sanitizeHttpUrl(item.applyLink, website || defaultSourceUrl);
    const applyEmail = sanitizeEmail(item.applyEmail);

    results.push({
      id: crypto.randomUUID(),
      companyName,
      website: website || defaultSourceUrl,
      jobName,
      applyEmail,
      applyLink: applyLink || website || defaultSourceUrl,
      jobDetails: (item.jobDetails || '').trim() || 'See application link for full details.',
      location: (item.location || '').trim() || 'Unspecified',
      languageFit: (item.languageFit || '').trim() || 'Unspecified',
      sourceType,
      sourceUrl: defaultSourceUrl,
      foundAt: now,
    });
  }

  return results;
}

export async function searchJobsWithGoogle(
  criteria: SearchCriteria,
  siteHints: string[] = []
): Promise<{ jobs: JobListing[]; groundingSources: GroundingSource[] }> {
  const ai = getAiClient();

  const jobTypePrompt =
    criteria.jobType === 'student_parttime'
      ? 'Focus on student jobs, Werkstudent, Teilzeit (part-time), or Aushilfe roles.'
      : criteria.jobType === 'minijob'
        ? 'Focus on Minijob (538 EUR / 556 EUR basis) or short-shift flexible roles.'
        : criteria.jobType === 'fulltime'
          ? 'Focus on full-time roles.'
          : 'Include part-time, student/Werkstudent, Minijob, and entry-level full-time roles.';

  const hostHints = Array.from(
    new Set(
      siteHints
        .map((raw) => {
          try {
            return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(
              /^www\./,
              ''
            );
          } catch {
            return '';
          }
        })
        .filter(Boolean)
    )
  ).slice(0, 60);

  const searchPrompt = [
    `Search Google for active, real job openings using BOTH English and German SEO job titles & keywords:`,
    `- Keywords: ${criteria.keywords} (also search equivalent German job titles like Lagerhelfer, Lagermitarbeiter, Kommissionierer, Verpacker, Versandhelfer, Aushilfe Lager, Werkstudent, Minijob, Quereinsteiger, or Spieleentwickler / Entwickler when relevant)`,
    `- Primary Location: ${criteria.location}`,
    `- Candidate Profile & Requirements: ${criteria.candidateProfile}`,
    `- Employment Type Preference: ${jobTypePrompt}`,
    ``,
    hostHints.length > 0
      ? `Prioritize searching across these target company career domains & job portals (plus other relevant German/Berlin portals): ${hostHints.join(', ')}`
      : `Look across major German & Berlin job portals (e.g., Arbeitsagentur, Stepstone, Indeed, EnglishJobs, Zenjob, Games-Career, GameJobs.co, BerlinStartupJobs, LinkedIn) AND direct employer career pages matching the keywords.`,
    `Find 10 to 15 specific, distinct job openings. For every opening found, include:`,
    `- Company name and company website`,
    `- Exact job title`,
    `- Direct application link or job posting URL`,
    `- Recruiting/application email address if publicly listed on the posting`,
    `- Specific city/district, language level needed (e.g. English OK, German A2, no German required), and practical job details (shift, contract type, pay if mentioned, student/junior suitability).`,
  ].join('\n');

  const groundedResponse = await callWithRetry(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: searchPrompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    })
  );

  const groundedText = groundedResponse.text || '';
  const chunks = groundedResponse.candidates?.[0]?.groundingMetadata?.groundingChunks || [];

  const groundingSources: GroundingSource[] = [];
  const seenUris = new Set<string>();
  for (const chunk of chunks) {
    const uri = sanitizeHttpUrl(chunk.web?.uri);
    const title = (chunk.web?.title || '').trim();
    if (uri && !seenUris.has(uri)) {
      seenUris.add(uri);
      groundingSources.push({ uri, title: title || uri });
    }
  }

  if (!groundedText.trim()) {
    return { jobs: [], groundingSources };
  }

  const normalizePrompt = [
    `Convert the verified Google search job findings below into a clean JSON array.`,
    `Rules:`,
    `1. Only include genuine job openings mentioned in the findings. Do NOT invent companies, emails, or URLs.`,
    `2. Match each job's applyLink and website to the exact verified URLs from the findings or Grounding URLs list below when available.`,
    `3. If no email address was found for a role, set applyEmail to "".`,
    `4. Keep jobDetails practical and concise (1-3 sentences covering shift, student/part-time fit, hourly pay if known, and language requirement).`,
    ``,
    `Search Findings:`,
    groundedText,
    ``,
    `Verified Grounding URLs:`,
    groundingSources.map((s) => `- ${s.title}: ${s.uri}`).join('\n') || 'None',
  ].join('\n');

  const structuredResponse = await callWithRetry(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: normalizePrompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: JOB_ARRAY_SCHEMA,
      },
    })
  );

  const rawJson = (structuredResponse.text ?? '[]').trim();
  let parsed: RawExtractedJob[] = [];
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    parsed = [];
  }

  const jobs = mapRawJobs(
    Array.isArray(parsed) ? parsed : [],
    'google_search',
    groundingSources[0]?.uri || 'https://www.google.com'
  );

  return { jobs, groundingSources };
}

export async function extractJobsFromScrapedPage(
  page: ScrapedPageData,
  criteria: SearchCriteria
): Promise<JobListing[]> {
  const ai = getAiClient();

  const prompt = [
    `You are extracting job openings from a scraped company or job-board webpage.`,
    ``,
    `Target Candidate Criteria:`,
    `- Keywords: ${criteria.keywords}`,
    `- Primary Location: ${criteria.location}`,
    `- Candidate Profile: ${criteria.candidateProfile}`,
    `- Employment Type: ${criteria.jobType}`,
    ``,
    `Scraped Page Metadata:`,
    `- Domain: ${page.domain}`,
    `- Page URL: ${page.careersPageChecked || page.finalUrl}`,
    `- Page Title: ${page.title}`,
    `- Discovered Emails on Page: ${page.emails.join(', ') || 'None'}`,
    ``,
    `Discovered Job/Career Links (text -> url):`,
    page.jobLinks
      .slice(0, 35)
      .map((l) => `- ${l.text} -> ${l.url}`)
      .join('\n') || 'None',
    ``,
    page.jsonLdJobs.length > 0
      ? `Structured JobPosting JSON-LD:\n${page.jsonLdJobs.join('\n')}\n`
      : '',
    `Visible Page Text (truncated):`,
    page.textContent,
    ``,
    `Instructions:`,
    `- Return ONLY jobs that are genuinely present in the scraped data above AND reasonably match the target keywords/location/candidate profile (or close entry-level equivalents in the target location).`,
    `- If the page has no relevant matching jobs (for example, it is unrelated, has no openings in ${criteria.location}, or only has unrelated senior corporate roles), return an empty array [].`,
    `- NEVER invent or guess job listings, emails, or URLs that are not supported by the scraped data.`,
    `- For applyLink, use the specific job link from Discovered Job/Career Links (or JSON-LD url) if present, otherwise use ${page.careersPageChecked || page.finalUrl}.`,
    `- For applyEmail, only use a real email from Discovered Emails or page text if it is for recruiting/applications; otherwise "".`,
  ].join('\n');

  const response = await callWithRetry(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: JOB_ARRAY_SCHEMA,
      },
    })
  );

  const rawJson = (response.text ?? '[]').trim();
  let parsed: RawExtractedJob[] = [];
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    parsed = [];
  }

  return mapRawJobs(
    Array.isArray(parsed) ? parsed : [],
    'website_scan',
    page.careersPageChecked || page.finalUrl
  );
}

export async function fallbackSiteGoogleSearch(
  rawUrl: string,
  criteria: SearchCriteria
): Promise<JobListing[]> {
  const ai = getAiClient();
  let hostname = rawUrl.trim();
  try {
    const parsed = new URL(/^https?:\/\//i.test(hostname) ? hostname : `https://${hostname}`);
    hostname = parsed.hostname.replace(/^www\./, '');
  } catch {
    return [];
  }

  const prompt = [
    `Search Google using site:${hostname} (and also check if ${hostname} uses an external applicant tracking board like Greenhouse, Personio, Lever, Workday, or Softgarden) for open jobs matching:`,
    `- Keywords: ${criteria.keywords}`,
    `- Location: ${criteria.location}`,
    `- Candidate Profile: ${criteria.candidateProfile}`,
    ``,
    `List up to 5 real, currently active matching jobs at this company with job title, apply URL, any public recruiting email, location, language fit, and brief job details. If none exist, say NO_JOBS_FOUND.`,
  ].join('\n');

  const grounded = await callWithRetry(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    })
  );

  const text = grounded.text || '';
  if (!text.trim() || text.includes('NO_JOBS_FOUND')) {
    return [];
  }

  const chunks = grounded.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const urls = chunks
    .map((c) => sanitizeHttpUrl(c.web?.uri))
    .filter((u): u is string => Boolean(u));

  const structured = await callWithRetry(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Extract only genuine matching jobs from these search results for ${hostname} into JSON. If no matching jobs in ${criteria.location} were found, return [].\n\nResults:\n${text}\n\nURLs:\n${urls.join('\n')}`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: JOB_ARRAY_SCHEMA,
      },
    })
  );

  let parsed: RawExtractedJob[] = [];
  try {
    parsed = JSON.parse((structured.text ?? '[]').trim());
  } catch {
    parsed = [];
  }

  return mapRawJobs(
    Array.isArray(parsed) ? parsed : [],
    'site_fallback',
    rawUrl
  );
}
