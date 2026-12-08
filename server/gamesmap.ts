import { validatePublicUrl } from './ssrf.ts';

export interface GamesMapCompany {
  name: string;
  city: string;
  state: string;
  category: string;
  website: string;
  careerUrl: string;
  scanUrl: string;
  email: string;
}

export interface GamesMapDirectoryResponse {
  fetchedAt: string;
  totalCompanies: number;
  withWebsitesCount: number;
  berlinCount: number;
  withCareerUrlCount: number;
  companies: GamesMapCompany[];
}

interface RawGamesMapCompany {
  name?: unknown;
  websites?: unknown;
  jobPostings?: unknown;
  emails?: unknown;
  address?: {
    city?: unknown;
    state?: unknown;
  } | null;
  categories?: Array<{ name?: unknown }> | null;
}

let cachedDirectory: { expiresAt: number; data: GamesMapDirectoryResponse } | null = null;
const CACHE_TTL_MS = 30 * 60 * 1000;

function normalizeHttpUrl(raw: string): string {
  const cleaned = raw.trim().replace(/[),.;]+$/, '');
  if (!cleaned) return '';
  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function isSocialOnlyUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return /(facebook\.com|instagram\.com|x\.com|twitter\.com|youtube\.com|tiktok\.com)/i.test(
      host
    );
  } catch {
    return false;
  }
}

function parseCompaniesFromRscHtml(html: string): RawGamesMapCompany[] {
  const scriptMatches = html.matchAll(/self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)/g);
  let fullStream = '';
  for (const m of scriptMatches) {
    try {
      fullStream += JSON.parse(`"${m[1]}"`);
    } catch {
      // ignore non-JSON chunk escapes
    }
  }

  const cIdx = fullStream.indexOf('"companies":[');
  if (cIdx === -1) {
    throw new Error('Could not locate companies dataset in gamesmap.de HTML.');
  }

  const start = fullStream.indexOf('[', cIdx);
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let end = -1;

  for (let i = start; i < fullStream.length; i += 1) {
    const ch = fullStream[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (!inStr) {
      if (ch === '[') depth += 1;
      else if (ch === ']') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
  }

  if (end === -1) {
    throw new Error('Failed to parse companies JSON array from gamesmap.de.');
  }

  const parsed = JSON.parse(fullStream.slice(start, end));
  return Array.isArray(parsed) ? parsed : [];
}

export async function fetchGamesMapDirectory(
  forceRefresh = false
): Promise<GamesMapDirectoryResponse> {
  if (!forceRefresh && cachedDirectory && Date.now() < cachedDirectory.expiresAt) {
    return cachedDirectory.data;
  }

  const target = await validatePublicUrl('https://gamesmap.de/en');
  const response = await fetch(target.toString(), {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(15000),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9,de;q=0.8',
    },
  });

  if (!response.ok) {
    throw new Error(`gamesmap.de returned HTTP ${response.status}`);
  }

  const html = await response.text();
  const rawCompanies = parseCompaniesFromRscHtml(html);

  const companies: GamesMapCompany[] = [];
  for (const raw of rawCompanies) {
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) continue;

    const rawWebsites = Array.isArray(raw.websites)
      ? raw.websites
          .filter((w): w is string => typeof w === 'string')
          .map(normalizeHttpUrl)
          .filter(Boolean)
      : [];
    const primaryWebsite =
      rawWebsites.find((w) => !isSocialOnlyUrl(w)) || rawWebsites[0] || '';

    const rawJobs = Array.isArray(raw.jobPostings)
      ? raw.jobPostings
          .filter((j): j is string => typeof j === 'string')
          .map(normalizeHttpUrl)
          .filter(Boolean)
      : [];
    const careerUrl = rawJobs.find((j) => !isSocialOnlyUrl(j)) || rawJobs[0] || '';

    const scanUrl = careerUrl || primaryWebsite;
    if (!scanUrl) continue;

    const city =
      raw.address && typeof raw.address.city === 'string'
        ? raw.address.city.trim()
        : '';
    const state =
      raw.address && typeof raw.address.state === 'string'
        ? raw.address.state.trim()
        : '';
    const category =
      Array.isArray(raw.categories) &&
      raw.categories[0] &&
      typeof raw.categories[0].name === 'string'
        ? raw.categories[0].name.trim()
        : 'Games Industry';
    const email =
      Array.isArray(raw.emails) && typeof raw.emails[0] === 'string'
        ? raw.emails[0].trim().toLowerCase()
        : '';

    companies.push({
      name,
      city,
      state,
      category,
      website: primaryWebsite || careerUrl,
      careerUrl,
      scanUrl,
      email,
    });
  }

  const berlinCount = companies.filter(
    (c) =>
      c.city.toLowerCase().includes('berlin') ||
      c.state.toLowerCase().includes('berlin')
  ).length;
  const withCareerUrlCount = companies.filter((c) => Boolean(c.careerUrl)).length;

  const data: GamesMapDirectoryResponse = {
    fetchedAt: new Date().toISOString(),
    totalCompanies: rawCompanies.length,
    withWebsitesCount: companies.length,
    berlinCount,
    withCareerUrlCount,
    companies,
  };

  cachedDirectory = {
    expiresAt: Date.now() + CACHE_TTL_MS,
    data,
  };

  return data;
}
