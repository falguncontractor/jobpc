import * as cheerio from 'cheerio';
import {
  type DirectJobCandidate,
  detectAtsTargetsFromCode,
  extractJobsFromUnknownJsonPayloads,
  fetchJobsFromAtsTarget,
} from './atsCrawler.ts';
import { crawlPageWithPuppeteer } from './browserCrawler.ts';
import { safeFetchHtml } from './ssrf.ts';

export interface ScrapedPageData {
  url: string;
  finalUrl: string;
  domain: string;
  title: string;
  emails: string[];
  jobLinks: Array<{ text: string; url: string }>;
  jsonLdJobs: string[];
  embeddedJsonPayloads: string[];
  atsHints: string[];
  textContent: string;
  careersPageChecked?: string;
  usedPuppeteer?: boolean;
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
  'unity',
  'unreal',
  'gameplay',
  'developer',
  'engineer',
  'programmer',
  'qa',
  'tester',
  'artist',
  'spiele',
  'game',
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
  const jsonLdNodes: JsonLdNode[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw || raw.length > 250000) return;
    if (raw.includes('JobPosting') || raw.includes('jobLocation') || raw.includes('hiringOrganization')) {
      try {
        const parsed = JSON.parse(raw);
        collectJobPostings(parsed, jsonLdNodes);
      } catch {
        // Fallback if script tag has non-standard wrapper
        if (raw.length <= 12000) {
          jsonLdJobs.push(raw);
        }
      }
    }
  });
  for (const node of jsonLdNodes.slice(0, 25)) {
    jsonLdJobs.push(JSON.stringify(node).slice(0, 8000));
  }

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
    // Skip same-page section hash anchors (e.g. #culture-values, #benefits)
    if (resolved.hash && resolved.hostname === parsedBase.hostname && resolved.pathname === parsedBase.pathname) {
      return;
    }

    const anchorText = $(el).text().replace(/\s+/g, ' ').trim();
    const hostLower = resolved.hostname.toLowerCase();
    const pathLower = resolved.pathname.toLowerCase();

    // Skip social profiles & non-job directory links
    if (
      /(facebook\.com|x\.com|twitter\.com|instagram\.com|youtube\.com|tiktok\.com|g\.page|maps\.google|apple\.com\/app|play\.google\.com)/i.test(
        hostLower
      ) ||
      (hostLower.includes('linkedin.com') && pathLower.startsWith('/company'))
    ) {
      return;
    }

    const combined = `${anchorText} ${pathLower} ${resolved.search}`.toLowerCase();

    const matchedKeyword = CAREER_KEYWORDS.some((kw) => combined.includes(kw));
    const isAts = ATS_HOSTS.some((host) => hostLower.includes(host));

    if (matchedKeyword || isAts) {
      const cleanUrl = resolved.toString();
      if (anchorText.length >= 4 && !jobLinksMap.has(cleanUrl) && jobLinksMap.size < 60) {
        jobLinksMap.set(cleanUrl, anchorText);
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

  const embeddedJsonPayloads: string[] = [];
  const nextData = $('script#__NEXT_DATA__').first().text().trim();
  if (nextData && nextData.length < 400_000) {
    embeddedJsonPayloads.push(nextData);
  }
  $('script[type="application/json"]').each((_, el) => {
    const id = $(el).attr('id') || '';
    if (id === '__NEXT_DATA__') return;
    const raw = $(el).text().trim();
    if (raw && raw.length > 60 && raw.length < 300_000 && /job|title|position|stelle/i.test(raw)) {
      if (embeddedJsonPayloads.length < 6) embeddedJsonPayloads.push(raw);
    }
  });

  const atsHints: string[] = [];
  $('iframe[src], script[src]').each((_, el) => {
    const src = ($(el).attr('src') || '').trim();
    if (
      src &&
      /greenhouse|lever\.co|personio|recruitee|ashbyhq|smartrecruiters|workable|softgarden|join\.com/i.test(
        src
      )
    ) {
      atsHints.push(src);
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
    embeddedJsonPayloads,
    atsHints,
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

    let activeHtml = primary.html;
    let activeFinalUrl = primary.finalUrl;
    let usedPuppeteer = false;
    let capturedJsonPayloads: string[] = [];
    let iframeUrls: string[] = [];

    const needsBrowserRender =
      primary.blocked ||
      !primary.html ||
      primary.status >= 400 ||
      primary.html.length < 1800 ||
      /just a moment|cf-browser-verification|enable javascript|__next_error__/i.test(primary.html);

    if (needsBrowserRender) {
      const rendered = await crawlPageWithPuppeteer(rawUrl);
      if (rendered.ok && rendered.html) {
        activeHtml = rendered.html;
        activeFinalUrl = rendered.finalUrl;
        capturedJsonPayloads = rendered.capturedJsonPayloads;
        iframeUrls = rendered.iframeUrls;
        usedPuppeteer = true;
      }
    }

    if (!activeHtml) {
      if (primary.blocked) {
        return {
          status: 'blocked',
          message: `Access restricted (HTTP ${primary.status}; Puppeteer fallback blocked)`,
        };
      }
      return {
        status: 'error',
        message: `HTTP ${primary.status} returned empty or error page`,
      };
    }

    let parsedPrimary = parseHtml(activeHtml, activeFinalUrl);

    // If static HTML parsed almost no readable body or no jobs, re-render with headless Chrome (Puppeteer)
    if (
      !usedPuppeteer &&
      parsedPrimary.textContent.length < 550 &&
      parsedPrimary.jsonLdJobs.length === 0 &&
      parsedPrimary.jobLinks.length < 3
    ) {
      const rendered = await crawlPageWithPuppeteer(activeFinalUrl);
      if (rendered.ok && rendered.html) {
        usedPuppeteer = true;
        activeFinalUrl = rendered.finalUrl;
        capturedJsonPayloads = rendered.capturedJsonPayloads;
        iframeUrls = rendered.iframeUrls;
        parsedPrimary = parseHtml(rendered.html, rendered.finalUrl);
      }
    }

    const parsedUrl = new URL(activeFinalUrl);
    const isLikelyHomepage = parsedUrl.pathname === '/' || parsedUrl.pathname.length <= 2;

    let finalData: ScrapedPageData = {
      url: rawUrl,
      finalUrl: activeFinalUrl,
      domain: parsedUrl.hostname.replace(/^www\./, ''),
      title: parsedPrimary.title,
      emails: parsedPrimary.emails,
      jobLinks: parsedPrimary.jobLinks,
      jsonLdJobs: parsedPrimary.jsonLdJobs,
      embeddedJsonPayloads: [...parsedPrimary.embeddedJsonPayloads, ...capturedJsonPayloads].slice(0, 10),
      atsHints: Array.from(new Set([...parsedPrimary.atsHints, ...iframeUrls])),
      textContent: parsedPrimary.textContent,
      usedPuppeteer,
    };

    // If the user gave a company homepage (or a page with no JSON-LD jobs) and we found a careers hub link, follow 1 hop
    if (
      (isLikelyHomepage || (parsedPrimary.jsonLdJobs.length === 0 && finalData.embeddedJsonPayloads.length === 0)) &&
      parsedPrimary.bestCareerSubpage &&
      parsedPrimary.bestCareerSubpage !== activeFinalUrl
    ) {
      try {
        const sub = await safeFetchHtml(parsedPrimary.bestCareerSubpage);
        let subHtml = sub.html;
        let subFinalUrl = sub.finalUrl;
        const subCapturedJson: string[] = [];
        const subIframes: string[] = [];

        if (!usedPuppeteer && (sub.blocked || !sub.html || sub.status >= 400)) {
          const renderedSub = await crawlPageWithPuppeteer(parsedPrimary.bestCareerSubpage);
          if (renderedSub.ok && renderedSub.html) {
            subHtml = renderedSub.html;
            subFinalUrl = renderedSub.finalUrl;
            subCapturedJson.push(...renderedSub.capturedJsonPayloads);
            subIframes.push(...renderedSub.iframeUrls);
            usedPuppeteer = true;
          }
        }

        if (subHtml) {
          const parsedSub = parseHtml(subHtml, subFinalUrl);
          const mergedEmails = Array.from(new Set([...parsedPrimary.emails, ...parsedSub.emails])).slice(0, 10);
          const mergedLinks = new Map<string, string>();
          for (const item of [...parsedSub.jobLinks, ...parsedPrimary.jobLinks]) {
            if (!mergedLinks.has(item.url) && mergedLinks.size < 65) {
              mergedLinks.set(item.url, item.text);
            }
          }
          finalData = {
            ...finalData,
            careersPageChecked: subFinalUrl,
            usedPuppeteer,
            emails: mergedEmails,
            jobLinks: Array.from(mergedLinks.entries()).map(([url, text]) => ({ url, text })),
            jsonLdJobs: [...parsedSub.jsonLdJobs, ...parsedPrimary.jsonLdJobs].slice(0, 15),
            embeddedJsonPayloads: [
              ...parsedSub.embeddedJsonPayloads,
              ...subCapturedJson,
              ...finalData.embeddedJsonPayloads,
            ].slice(0, 12),
            atsHints: Array.from(
              new Set([...finalData.atsHints, ...parsedSub.atsHints, ...subIframes])
            ),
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
      message: usedPuppeteer ? 'Page rendered with Puppeteer crawler' : 'Page fetched',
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

interface JsonLdNode {
  '@type'?: string | string[];
  '@graph'?: JsonLdNode[];
  title?: string;
  name?: string;
  description?: string;
  url?: string;
  hiringOrganization?: { name?: string; sameAs?: string; url?: string } | string;
  jobLocation?:
    | { address?: { addressLocality?: string; addressRegion?: string; addressCountry?: string } }
    | Array<{ address?: { addressLocality?: string; addressRegion?: string; addressCountry?: string } }>;
  employmentType?: string | string[];
}

function collectJobPostings(node: unknown, out: JsonLdNode[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJobPostings(item, out);
    return;
  }
  const obj = node as JsonLdNode;
  const types = Array.isArray(obj['@type']) ? obj['@type'] : [obj['@type']];
  if (types.some((t) => typeof t === 'string' && t.toLowerCase().includes('jobposting'))) {
    out.push(obj);
  }
  if (Array.isArray(obj['@graph'])) {
    for (const g of obj['@graph']) collectJobPostings(g, out);
  }
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

const BILINGUAL_SEO_SYNONYMS: Array<[RegExp, string[]]> = [
  [/warehouse|lager|logistics|logistik|packer|picker|fulfillment/i, [
    'lager', 'lagerhelfer', 'lagermitarbeiter', 'kommissionierer', 'verpacker',
    'versand', 'logistik', 'sortierer', 'warenverräumer', 'wareneingang',
    'quereinsteiger', 'aushilfe', 'zusteller', 'fahrer', 'lieferant', 'warehouse',
    'logistics', 'picker', 'packer', 'fulfillment', 'courier', 'hub',
  ]],
  [/student|werkstudent|part-time|minijob|aushilfe|teilzeit/i, [
    'student', 'werkstudent', 'studentenjob', 'minijob', 'nebenjob',
    'aushilfe', 'teilzeit', 'part-time', 'part time',
  ]],
  [/game|unity|unreal|gameplay|c\+\+|developer|qa/i, [
    'game', 'games', 'gaming', 'unity', 'unreal', 'c++', 'c#', 'gameplay',
    'spieleentwickler', 'entwickler', 'programmierer', 'developer', 'engineer',
    'technical artist', '3d artist', 'qa', 'tester', 'designer', 'werkstudent',
  ]],
];

function expandBilingualSeoKeywords(keywordsRaw: string): string[] {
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

export function extractDirectJobsFromScrapedPage(
  page: ScrapedPageData,
  keywordsRaw: string,
  locationRaw: string,
  allowHtmlLinkFallback = false
): Array<{
  companyName: string;
  website: string;
  jobName: string;
  applyEmail: string;
  applyLink: string;
  jobDetails: string;
  location: string;
  languageFit: string;
}> {
  const keywords = expandBilingualSeoKeywords(keywordsRaw);
  const locationTokens = locationRaw
    .split(/[,;/|]+/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l.length >= 2);

  const primaryEmail =
    page.emails.find((e) => /(job|career|karriere|hr|recruit|bewerb|talent|info)/i.test(e)) ||
    page.emails[0] ||
    '';
  const baseWebsite = `https://${page.domain}`;

  // 1. Parse structured Schema.org JobPosting JSON-LD (exact data published by employer/board)
  const postings: JsonLdNode[] = [];
  for (const rawJson of page.jsonLdJobs) {
    try {
      const parsed = JSON.parse(rawJson);
      collectJobPostings(parsed, postings);
    } catch {
      // ignore malformed JSON-LD blocks
    }
  }

  const results: Array<{
    companyName: string;
    website: string;
    jobName: string;
    applyEmail: string;
    applyLink: string;
    jobDetails: string;
    location: string;
    languageFit: string;
  }> = [];

  for (const post of postings) {
    const title = (post.title || post.name || '').trim();
    if (!title) continue;

    const desc = stripHtmlTags(post.description || '').slice(0, 260);
    const orgName =
      typeof post.hiringOrganization === 'string'
        ? post.hiringOrganization
        : post.hiringOrganization?.name || page.domain;
    const orgWebsite =
      typeof post.hiringOrganization === 'object' && post.hiringOrganization
        ? post.hiringOrganization.sameAs || post.hiringOrganization.url || baseWebsite
        : baseWebsite;

    let loc = '';
    const jl = Array.isArray(post.jobLocation) ? post.jobLocation[0] : post.jobLocation;
    if (jl && typeof jl === 'object' && jl.address) {
      loc = [jl.address.addressLocality, jl.address.addressRegion, jl.address.addressCountry]
        .filter(Boolean)
        .join(', ');
    }

    const haystack = `${title} ${desc} ${loc}`.toLowerCase();
    const matchesKeyword =
      keywords.length === 0 || keywords.some((kw) => haystack.includes(kw));
    const matchesLocation =
      locationTokens.length === 0 ||
      !loc ||
      locationTokens.some((lt) => haystack.includes(lt));

    if (!matchesKeyword || !matchesLocation) continue;

    const empType = Array.isArray(post.employmentType)
      ? post.employmentType.join(', ')
      : post.employmentType || '';
    const langHint = /english|englisch/i.test(haystack)
      ? 'English OK'
      : /\ba2\b|basic german|grundkenntnisse/i.test(haystack)
        ? 'German A2'
        : 'See posting';

    results.push({
      companyName: orgName.trim(),
      website: orgWebsite,
      jobName: title,
      applyEmail: primaryEmail,
      applyLink: post.url || page.careersPageChecked || page.finalUrl,
      jobDetails: [empType ? `Type: ${empType}.` : '', desc]
        .filter(Boolean)
        .join(' ')
        .trim() || 'See application link for details.',
      location: loc || locationRaw || 'Unspecified',
      languageFit: langHint,
    });
  }

  if (results.length > 0 || !allowHtmlLinkFallback) {
    return results.slice(0, 12);
  }

  // 2. Fallback: extract direct HTML job links whose anchor text clearly represents a matching job opening
  const seenUrls = new Set<string>();
  const genericNavLabels = new Set([
    'jobs',
    'careers',
    'karriere',
    'open positions',
    'stellenangebote',
    'apply',
    'apply now',
    'mehr erfahren',
    'learn more',
    'all jobs',
    'view all',
    'part-time jobs',
    'full-time jobs',
    'warehouse & logistics jobs',
    'benefits',
    'culture & values',
    'global offices',
    'imprint',
    'impressum',
    'privacy',
    'datenschutz',
    'contact',
    'about',
  ]);

  const otherGermanCities = [
    'hamburg',
    'munich',
    'münchen',
    'frankfurt',
    'köln',
    'cologne',
    'stuttgart',
    'düsseldorf',
    'leipzig',
    'dresden',
    'bremen',
    'hannover',
    'nürnberg',
    'dortmund',
    'essen',
  ].filter((city) => !locationTokens.some((lt) => city.includes(lt) || lt.includes(city)));

  const roleSignalRegex =
    /(\(m\/w\/d\)|\(w\/m\/d\)|\(d\/f\/m\)|\(f\/m\/d\)|\(all genders\)|lagerhelfer|lagermitarbeiter|kommissionierer|verpacker|versand|werkstudent|minijob|aushilfe|praktikum|developer|programmer|engineer|artist|designer|tester|producer|manager|specialist|coordinator|driver|courier|picker|packer|assistant)/i;
  const detailPathRegex =
    /(\/job\/|\/jobs\/[^/]+|\/clickout\/|\/stelle\/|\/stellenangebot|\/position\/|\/opening\/|\/career\/[^/]+|personio|greenhouse|lever|softgarden|workable|join\.com)/i;

  const rawTitlePrefix = page.title.split(/[|\-–—:]/)[0].trim();
  const isGenericBoardTitle =
    !rawTitlePrefix ||
    rawTitlePrefix.length > 42 ||
    /^(warehouse|jobs|karriere|careers|stellenangebote|find|search|gaming jobs)/i.test(rawTitlePrefix);
  const defaultCompanyLabel = isGenericBoardTitle ? page.domain : rawTitlePrefix;

  for (const link of page.jobLinks) {
    const label = link.text.replace(/\s+/g, ' ').trim();
    const labelLower = label.toLowerCase();
    let parsedLink: URL;
    try {
      parsedLink = new URL(link.url);
    } catch {
      continue;
    }
    const pathLower = parsedLink.pathname.toLowerCase();
    const urlLower = link.url.toLowerCase();

    if (label.length < 8 || label.length > 140) continue;
    if (label.startsWith('/')) continue;
    if (parsedLink.hash) continue;
    if (genericNavLabels.has(labelLower)) continue;
    if (/^(jobs|all|view|see|find)\b.*\bjobs$/i.test(label)) continue;
    if (/\bfreie stellen\b|\boffene stellen\b|\bopen jobs\b/i.test(labelLower)) continue;
    if (
      parsedLink.hostname.toLowerCase().includes('linkedin.com') &&
      pathLower.startsWith('/jobs/') &&
      !pathLower.includes('/jobs/view/')
    ) {
      continue;
    }
    if (
      /(\/personal\/|\/erfolgsgeschichten\/|\/fuer-unternehmen|\/for-employers|\/blog\/|\/news\/|\/press\/|\/about\/|\/imprint|\/privacy)/i.test(
        pathLower
      )
    ) {
      continue;
    }
    if (seenUrls.has(link.url)) continue;

    // Exclude links explicitly targeting another city when location filter is set (e.g., Berlin)
    if (locationTokens.length > 0) {
      const linkTargetsOtherCity =
        otherGermanCities.some((city) => labelLower.includes(city) || pathLower.includes(`/${city}`)) &&
        !locationTokens.some((lt) => `${labelLower} ${pathLower}`.includes(lt));
      if (linkTargetsOtherCity) continue;
    }

    const labelMatches = keywords.filter((kw) => labelLower.includes(kw));
    const hasRoleSignal = roleSignalRegex.test(label);
    const hasDetailUrl = detailPathRegex.test(urlLower);

    // Require either a clear job role signal OR a specific job-detail URL + keyword match
    if (!hasRoleSignal && !(hasDetailUrl && labelMatches.length > 0)) {
      continue;
    }
    if (labelMatches.length === 0 && !(hasDetailUrl && hasRoleSignal)) {
      continue;
    }

    const atMatch = label.match(/^(.+?)\s+(?:at|bei)\s+([^-–|]{2,45})$/i);
    const companyName = atMatch ? atMatch[2].trim() : defaultCompanyLabel;
    const jobName = atMatch ? atMatch[1].trim() : label;

    seenUrls.add(link.url);
    results.push({
      companyName,
      website: baseWebsite,
      jobName,
      applyEmail: primaryEmail,
      applyLink: link.url,
      jobDetails: `Matched "${(labelMatches.length > 0 ? labelMatches : ['role']).join(', ')}" on ${page.domain}. Open the apply link for full role requirements.`,
      location:
        locationTokens.find((lt) => `${labelLower} ${pathLower}`.includes(lt))
          ? locationRaw
          : page.textContent.toLowerCase().includes(locationTokens[0] || '')
            ? locationRaw
            : 'See posting',
      languageFit: /english|englisch/i.test(`${labelLower} ${urlLower}`) ? 'English OK' : 'See posting',
    });

    if (results.length >= 10) break;
  }

  return results;
}

export async function extractSmartJobsFromScrapedPage(
  page: ScrapedPageData,
  keywordsRaw: string,
  locationRaw: string
): Promise<{ jobs: DirectJobCandidate[]; method: string }> {
  // 1. Structured Schema.org JobPosting JSON-LD
  const jsonLd = extractDirectJobsFromScrapedPage(page, keywordsRaw, locationRaw, false);
  if (jsonLd.length > 0) {
    return { jobs: jsonLd, method: 'JSON-LD JobPosting' };
  }

  const primaryEmail =
    page.emails.find((e) => /(job|career|karriere|hr|recruit|bewerb|talent|info)/i.test(e)) ||
    page.emails[0] ||
    '';

  // 2. Public ATS API detection from page code/iframes/links (Greenhouse, Lever, Personio, Recruitee, Ashby, SmartRecruiters, Workable)
  const allUrls = [
    page.url,
    page.finalUrl,
    page.careersPageChecked || '',
    ...page.atsHints,
    ...page.jobLinks.map((l) => l.url),
  ].filter(Boolean);

  const atsTargets = detectAtsTargetsFromCode(page.embeddedJsonPayloads.join('\n'), allUrls);
  for (const target of atsTargets) {
    const atsJobs = await fetchJobsFromAtsTarget(
      target,
      page.domain,
      primaryEmail,
      keywordsRaw,
      locationRaw
    );
    if (atsJobs.length > 0) {
      return { jobs: atsJobs, method: `${target.provider.toUpperCase()} API` };
    }
  }

  // 3. Embedded __NEXT_DATA__ or Puppeteer-captured XHR JSON API payloads
  if (page.embeddedJsonPayloads.length > 0) {
    const jsonJobs = extractJobsFromUnknownJsonPayloads(
      page.embeddedJsonPayloads,
      page.domain,
      page.careersPageChecked || page.finalUrl,
      primaryEmail,
      keywordsRaw,
      locationRaw
    );
    if (jsonJobs.length > 0) {
      return {
        jobs: jsonJobs,
        method: page.usedPuppeteer ? 'Puppeteer XHR/JSON' : 'Embedded Page JSON',
      };
    }
  }

  // 4. Tightly filtered HTML job links (from static fetch or Puppeteer rendered DOM)
  const htmlJobs = extractDirectJobsFromScrapedPage(page, keywordsRaw, locationRaw, true);
  if (htmlJobs.length > 0) {
    return {
      jobs: htmlJobs,
      method: page.usedPuppeteer ? 'Puppeteer DOM Crawler' : 'HTML Job Links',
    };
  }

  return { jobs: [], method: '' };
}

