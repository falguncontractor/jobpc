import * as cheerio from 'cheerio';
import { validatePublicUrl } from './ssrf.ts';

export interface DirectJobCandidate {
  companyName: string;
  website: string;
  jobName: string;
  applyEmail: string;
  applyLink: string;
  jobDetails: string;
  location: string;
  languageFit: string;
}

const BILINGUAL_SEO_SYNONYMS: Array<[RegExp, string[]]> = [
  [
    /warehouse|lager|logistics|logistik|packer|picker|fulfillment/i,
    [
      'lager',
      'lagerhelfer',
      'lagermitarbeiter',
      'kommissionierer',
      'verpacker',
      'versand',
      'logistik',
      'sortierer',
      'warenverräumer',
      'wareneingang',
      'quereinsteiger',
      'aushilfe',
      'zusteller',
      'fahrer',
      'lieferant',
      'warehouse',
      'logistics',
      'picker',
      'packer',
      'fulfillment',
      'courier',
      'hub',
      'operations',
    ],
  ],
  [
    /student|werkstudent|part-time|minijob|aushilfe|teilzeit/i,
    [
      'student',
      'werkstudent',
      'working student',
      'studentenjob',
      'minijob',
      'nebenjob',
      'aushilfe',
      'teilzeit',
      'part-time',
      'part time',
    ],
  ],
  [
    /game|unity|unreal|gameplay|c\+\+|developer|qa|software|engineer/i,
    [
      'game',
      'games',
      'gaming',
      'unity',
      'unreal',
      'c++',
      'c#',
      'gameplay',
      'spieleentwickler',
      'entwickler',
      'programmierer',
      'developer',
      'engineer',
      'technical artist',
      '3d artist',
      'qa',
      'tester',
      'designer',
      'producer',
      'werkstudent',
      'typescript',
      'backend',
      'frontend',
    ],
  ],
];

export function expandBilingualSeoKeywords(keywordsRaw: string): string[] {
  const base = keywordsRaw
    .split(/[,;/|]+/)
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 2);
  const expanded = new Set<string>(base);
  const combined = keywordsRaw.toLowerCase();
  for (const [pattern, synonyms] of BILINGUAL_SEO_SYNONYMS) {
    if (pattern.test(combined)) {
      for (const syn of synonyms) expanded.add(syn);
    }
  }
  return Array.from(expanded);
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesSearchFilter(
  title: string,
  desc: string,
  loc: string,
  keywordsRaw: string,
  locationRaw: string
): boolean {
  const keywords = expandBilingualSeoKeywords(keywordsRaw);
  const locationTokens = locationRaw
    .split(/[,;/|]+/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l.length >= 2);

  const haystack = `${title} ${desc} ${loc}`.toLowerCase();
  const hasKeyword =
    keywords.length === 0 || keywords.some((kw) => haystack.includes(kw));
  if (!hasKeyword) return false;

  if (locationTokens.length > 0 && loc.trim()) {
    const locLower = loc.toLowerCase();
    const matchesLoc =
      locationTokens.some((lt) => locLower.includes(lt)) ||
      locLower.includes('remote') ||
      locLower.includes('hybrid') ||
      locLower.includes('germany') ||
      locLower.includes('deutschland');
    if (!matchesLoc) return false;
  }

  return true;
}

async function fetchSafeApiText(
  rawUrl: string,
  init: RequestInit = {}
): Promise<string | null> {
  try {
    const valid = await validatePublicUrl(rawUrl);
    const res = await fetch(valid.toString(), {
      ...init,
      redirect: 'follow',
      signal: AbortSignal.timeout(7000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'application/json, application/xml, text/xml, text/plain, */*',
        ...(init.headers || {}),
      },
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.slice(0, 1_500_000);
  } catch {
    return null;
  }
}

export interface DetectedAtsTarget {
  provider: 'greenhouse' | 'lever' | 'personio' | 'recruitee' | 'ashby' | 'smartrecruiters' | 'workable';
  slug: string;
  host?: string;
}

export function detectAtsTargetsFromCode(
  htmlOrLinks: string,
  urls: string[]
): DetectedAtsTarget[] {
  const blob = `${htmlOrLinks}\n${urls.join('\n')}`;
  const seen = new Set<string>();
  const targets: DetectedAtsTarget[] = [];

  const add = (t: DetectedAtsTarget) => {
    const key = `${t.provider}:${t.slug.toLowerCase()}`;
    if (!seen.has(key) && t.slug && t.slug.length >= 2) {
      seen.add(key);
      targets.push(t);
    }
  };

  // Greenhouse
  for (const m of blob.matchAll(
    /(?:boards|job-boards|boards-api)\.greenhouse\.io\/(?:v1\/boards\/|embed\/job_board\?for=)?([a-zA-Z0-9_-]+)/gi
  )) {
    if (m[1] && m[1] !== 'embed' && m[1] !== 'v1') {
      add({ provider: 'greenhouse', slug: m[1] });
    }
  }

  // Lever
  for (const m of blob.matchAll(
    /(?:jobs|api)\.lever\.co\/(?:v0\/postings\/)?([a-zA-Z0-9_-]+)/gi
  )) {
    if (m[1] && m[1] !== 'v0') {
      add({ provider: 'lever', slug: m[1] });
    }
  }

  // Personio (.jobs.personio.de or .jobs.personio.com)
  for (const m of blob.matchAll(
    /https?:\/\/([a-zA-Z0-9-]+)\.jobs\.personio\.(de|com)/gi
  )) {
    add({
      provider: 'personio',
      slug: m[1],
      host: `${m[1]}.jobs.personio.${m[2].toLowerCase()}`,
    });
  }

  // Recruitee
  for (const m of blob.matchAll(/https?:\/\/([a-zA-Z0-9-]+)\.recruitee\.com/gi)) {
    add({ provider: 'recruitee', slug: m[1] });
  }

  // Ashby
  for (const m of blob.matchAll(/jobs\.ashbyhq\.com\/([a-zA-Z0-9_-]+)/gi)) {
    add({ provider: 'ashby', slug: m[1] });
  }

  // SmartRecruiters
  for (const m of blob.matchAll(
    /(?:careers|jobs)\.smartrecruiters\.com\/([a-zA-Z0-9_-]+)/gi
  )) {
    add({ provider: 'smartrecruiters', slug: m[1] });
  }

  // Workable
  for (const m of blob.matchAll(/apply\.workable\.com\/([a-zA-Z0-9_-]+)/gi)) {
    if (m[1] !== 'api' && m[1] !== 'j') {
      add({ provider: 'workable', slug: m[1] });
    }
  }

  return targets.slice(0, 4);
}

export async function fetchJobsFromAtsTarget(
  target: DetectedAtsTarget,
  companyDomain: string,
  defaultEmail: string,
  keywordsRaw: string,
  locationRaw: string
): Promise<DirectJobCandidate[]> {
  const out: DirectJobCandidate[] = [];
  const website = `https://${companyDomain}`;

  if (target.provider === 'greenhouse') {
    const raw = await fetchSafeApiText(
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(target.slug)}/jobs?content=true`
    );
    if (!raw) return out;
    try {
      const data = JSON.parse(raw) as {
        jobs?: Array<{
          title?: string;
          absolute_url?: string;
          location?: { name?: string };
          content?: string;
        }>;
      };
      for (const job of data.jobs || []) {
        const title = (job.title || '').trim();
        const loc = (job.location?.name || '').trim();
        const desc = stripTags(job.content || '').slice(0, 260);
        if (!title || !matchesSearchFilter(title, desc, loc, keywordsRaw, locationRaw)) continue;
        out.push({
          companyName: target.slug.replace(/[-_]/g, ' '),
          website,
          jobName: title,
          applyEmail: defaultEmail,
          applyLink: job.absolute_url || `https://boards.greenhouse.io/${target.slug}`,
          jobDetails: desc || `Open position via Greenhouse (${loc || 'see posting'}).`,
          location: loc || locationRaw || 'Unspecified',
          languageFit: /english|englisch/i.test(`${title} ${desc}`) ? 'English OK' : 'See posting',
        });
      }
    } catch {
      // ignore invalid JSON
    }
  } else if (target.provider === 'lever') {
    const raw = await fetchSafeApiText(
      `https://api.lever.co/v0/postings/${encodeURIComponent(target.slug)}?mode=json`
    );
    if (!raw) return out;
    try {
      const list = JSON.parse(raw) as Array<{
        text?: string;
        hostedUrl?: string;
        applyUrl?: string;
        categories?: { location?: string; commitment?: string };
        descriptionPlain?: string;
      }>;
      if (Array.isArray(list)) {
        for (const job of list) {
          const title = (job.text || '').trim();
          const loc = (job.categories?.location || '').trim();
          const desc = (job.descriptionPlain || '').replace(/\s+/g, ' ').trim().slice(0, 260);
          if (!title || !matchesSearchFilter(title, desc, loc, keywordsRaw, locationRaw)) continue;
          out.push({
            companyName: target.slug.replace(/[-_]/g, ' '),
            website,
            jobName: title,
            applyEmail: defaultEmail,
            applyLink: job.hostedUrl || job.applyUrl || `https://jobs.lever.co/${target.slug}`,
            jobDetails: desc || `Lever posting (${job.categories?.commitment || 'see details'}).`,
            location: loc || locationRaw || 'Unspecified',
            languageFit: /english|englisch/i.test(`${title} ${desc}`) ? 'English OK' : 'See posting',
          });
        }
      }
    } catch {
      // ignore invalid JSON
    }
  } else if (target.provider === 'personio' && target.host) {
    const xml = await fetchSafeApiText(`https://${target.host}/xml`);
    if (xml && xml.includes('<position')) {
      const $ = cheerio.load(xml, { xmlMode: true });
      $('position').each((_, el) => {
        const id = $(el).find('id').first().text().trim();
        const title = $(el).find('name').first().text().trim();
        const loc = $(el).find('office').first().text().trim();
        const schedule = $(el).find('schedule').first().text().trim();
        const desc = stripTags($(el).find('jobDescriptions jobDescription value').text()).slice(0, 260);
        if (!title || !matchesSearchFilter(title, desc, loc, keywordsRaw, locationRaw)) return;
        out.push({
          companyName: target.slug.replace(/[-_]/g, ' '),
          website,
          jobName: title,
          applyEmail: defaultEmail,
          applyLink: id ? `https://${target.host}/job/${id}` : `https://${target.host}`,
          jobDetails: [schedule ? `Schedule: ${schedule}.` : '', desc].filter(Boolean).join(' ').trim(),
          location: loc || locationRaw || 'Unspecified',
          languageFit: /english|englisch/i.test(`${title} ${desc}`) ? 'English OK' : 'See posting',
        });
      });
    }
  } else if (target.provider === 'recruitee') {
    const raw = await fetchSafeApiText(
      `https://${encodeURIComponent(target.slug)}.recruitee.com/api/offers/`
    );
    if (!raw) return out;
    try {
      const data = JSON.parse(raw) as {
        offers?: Array<{
          title?: string;
          careers_url?: string;
          location?: string;
          city?: string;
          description?: string;
        }>;
      };
      for (const offer of data.offers || []) {
        const title = (offer.title || '').trim();
        const loc = (offer.location || offer.city || '').trim();
        const desc = stripTags(offer.description || '').slice(0, 260);
        if (!title || !matchesSearchFilter(title, desc, loc, keywordsRaw, locationRaw)) continue;
        out.push({
          companyName: target.slug.replace(/[-_]/g, ' '),
          website,
          jobName: title,
          applyEmail: defaultEmail,
          applyLink: offer.careers_url || `https://${target.slug}.recruitee.com`,
          jobDetails: desc || 'Recruitee career portal opening.',
          location: loc || locationRaw || 'Unspecified',
          languageFit: /english|englisch/i.test(`${title} ${desc}`) ? 'English OK' : 'See posting',
        });
      }
    } catch {
      // ignore
    }
  } else if (target.provider === 'ashby') {
    const raw = await fetchSafeApiText(
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(target.slug)}`
    );
    if (!raw) return out;
    try {
      const data = JSON.parse(raw) as {
        jobs?: Array<{
          title?: string;
          jobUrl?: string;
          applyUrl?: string;
          location?: string;
          employmentType?: string;
          descriptionPlain?: string;
        }>;
      };
      for (const job of data.jobs || []) {
        const title = (job.title || '').trim();
        const loc = (job.location || '').trim();
        const desc = (job.descriptionPlain || '').replace(/\s+/g, ' ').trim().slice(0, 260);
        if (!title || !matchesSearchFilter(title, desc, loc, keywordsRaw, locationRaw)) continue;
        out.push({
          companyName: target.slug.replace(/[-_]/g, ' '),
          website,
          jobName: title,
          applyEmail: defaultEmail,
          applyLink: job.jobUrl || job.applyUrl || `https://jobs.ashbyhq.com/${target.slug}`,
          jobDetails: [job.employmentType ? `Type: ${job.employmentType}.` : '', desc]
            .filter(Boolean)
            .join(' ')
            .trim(),
          location: loc || locationRaw || 'Unspecified',
          languageFit: /english|englisch/i.test(`${title} ${desc}`) ? 'English OK' : 'See posting',
        });
      }
    } catch {
      // ignore
    }
  } else if (target.provider === 'smartrecruiters') {
    const raw = await fetchSafeApiText(
      `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(target.slug)}/postings?limit=50`
    );
    if (!raw) return out;
    try {
      const data = JSON.parse(raw) as {
        content?: Array<{
          id?: string;
          name?: string;
          location?: { city?: string; country?: string };
          typeOfEmployment?: { label?: string };
        }>;
      };
      for (const job of data.content || []) {
        const title = (job.name || '').trim();
        const loc = [job.location?.city, job.location?.country].filter(Boolean).join(', ');
        if (!title || !matchesSearchFilter(title, '', loc, keywordsRaw, locationRaw)) continue;
        out.push({
          companyName: target.slug.replace(/[-_]/g, ' '),
          website,
          jobName: title,
          applyEmail: defaultEmail,
          applyLink: job.id
            ? `https://jobs.smartrecruiters.com/${target.slug}/${job.id}`
            : `https://careers.smartrecruiters.com/${target.slug}`,
          jobDetails: job.typeOfEmployment?.label
            ? `Employment type: ${job.typeOfEmployment.label}.`
            : 'SmartRecruiters career portal posting.',
          location: loc || locationRaw || 'Unspecified',
          languageFit: /english|englisch/i.test(title) ? 'English OK' : 'See posting',
        });
      }
    } catch {
      // ignore
    }
  } else if (target.provider === 'workable') {
    const raw = await fetchSafeApiText(
      `https://apply.workable.com/api/v3/accounts/${encodeURIComponent(target.slug)}/jobs`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: '', location: [], department: [], worktype: [], remote: [] }),
      }
    );
    if (!raw) return out;
    try {
      const data = JSON.parse(raw) as {
        results?: Array<{
          title?: string;
          shortcode?: string;
          type?: string;
          location?: { city?: string; country?: string };
        }>;
      };
      for (const job of data.results || []) {
        const title = (job.title || '').trim();
        const loc = [job.location?.city, job.location?.country].filter(Boolean).join(', ');
        if (!title || !matchesSearchFilter(title, '', loc, keywordsRaw, locationRaw)) continue;
        out.push({
          companyName: target.slug.replace(/[-_]/g, ' '),
          website,
          jobName: title,
          applyEmail: defaultEmail,
          applyLink: job.shortcode
            ? `https://apply.workable.com/${target.slug}/j/${job.shortcode}/`
            : `https://apply.workable.com/${target.slug}/`,
          jobDetails: job.type ? `Workable type: ${job.type}.` : 'Workable career portal posting.',
          location: loc || locationRaw || 'Unspecified',
          languageFit: /english|englisch/i.test(title) ? 'English OK' : 'See posting',
        });
      }
    } catch {
      // ignore
    }
  }

  return out.slice(0, 12);
}

// Walks arbitrary embedded JSON payloads (__NEXT_DATA__, XHR API responses) to find real job objects
export function extractJobsFromUnknownJsonPayloads(
  payloads: string[],
  companyDomain: string,
  baseUrl: string,
  defaultEmail: string,
  keywordsRaw: string,
  locationRaw: string
): DirectJobCandidate[] {
  const results: DirectJobCandidate[] = [];
  const seen = new Set<string>();
  const baseWebsite = `https://${companyDomain}`;

  function walk(node: unknown, depth: number): void {
    if (depth > 8 || !node || typeof node !== 'object' || results.length >= 12) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const obj = node as Record<string, unknown>;
    const rawTitle =
      (typeof obj.title === 'string' && obj.title) ||
      (typeof obj.jobTitle === 'string' && obj.jobTitle) ||
      (typeof obj.positionTitle === 'string' && obj.positionTitle) ||
      (typeof obj.headline === 'string' && obj.headline) ||
      '';
    const rawUrl =
      (typeof obj.absolute_url === 'string' && obj.absolute_url) ||
      (typeof obj.applyUrl === 'string' && obj.applyUrl) ||
      (typeof obj.hostedUrl === 'string' && obj.hostedUrl) ||
      (typeof obj.jobUrl === 'string' && obj.jobUrl) ||
      (typeof obj.url === 'string' && obj.url) ||
      (typeof obj.externalPath === 'string' && obj.externalPath) ||
      '';

    if (rawTitle && rawUrl && rawTitle.length >= 6 && rawTitle.length <= 130) {
      let resolvedUrl = '';
      try {
        resolvedUrl = new URL(rawUrl, baseUrl).toString();
      } catch {
        resolvedUrl = '';
      }
      const rawLoc =
        (typeof obj.location === 'string' && obj.location) ||
        (typeof obj.city === 'string' && obj.city) ||
        (typeof obj.locationsText === 'string' && obj.locationsText) ||
        (obj.location && typeof obj.location === 'object' && typeof (obj.location as { name?: unknown }).name === 'string'
          ? ((obj.location as { name: string }).name)
          : '') ||
        '';
      const rawDesc =
        (typeof obj.descriptionPlain === 'string' && obj.descriptionPlain) ||
        (typeof obj.description === 'string' && stripTags(obj.description)) ||
        (typeof obj.summary === 'string' && obj.summary) ||
        '';
      const rawCompany =
        (typeof obj.companyName === 'string' && obj.companyName) ||
        (typeof obj.company === 'string' && obj.company) ||
        companyDomain;

      if (
        resolvedUrl &&
        resolvedUrl.startsWith('http') &&
        matchesSearchFilter(rawTitle, rawDesc, rawLoc, keywordsRaw, locationRaw)
      ) {
        const key = `${rawTitle.toLowerCase()}::${resolvedUrl.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push({
            companyName: rawCompany.trim() || companyDomain,
            website: baseWebsite,
            jobName: rawTitle.trim(),
            applyEmail: defaultEmail,
            applyLink: resolvedUrl,
            jobDetails:
              rawDesc.replace(/\s+/g, ' ').trim().slice(0, 260) ||
              `Extracted from site JSON/API data on ${companyDomain}.`,
            location: rawLoc.trim() || locationRaw || 'See posting',
            languageFit: /english|englisch/i.test(`${rawTitle} ${rawDesc}`)
              ? 'English OK'
              : 'See posting',
          });
        }
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') {
        walk(val, depth + 1);
      }
    }
  }

  for (const raw of payloads) {
    try {
      const parsed = JSON.parse(raw);
      walk(parsed, 0);
    } catch {
      // ignore non-JSON payloads
    }
  }

  return results;
}
