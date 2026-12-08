import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Loader2,
  Mail,
  Pause,
  Play,
  Search,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { JobDetailDrawer } from './components/JobDetailDrawer';
import {
  DEFAULT_CRITERIA,
  SEARCH_PRESETS,
  SITE_DIRECTORY_PACKS,
  WAREHOUSE_100_SITES,
} from './data/presets';
import type {
  GamesMapDirectoryResponse,
  GroundingSource,
  JobListing,
  SearchCriteria,
  SiteScanResult,
} from './types/job';
import { ApiFetchError, apiFetchJson } from './utils/api';
import {
  downloadGamesMapDirectoryXlsx,
  downloadJobsCsv,
  downloadJobsXlsx,
} from './utils/exportCsv';

type ActiveView = 'workbench' | 'scan_log';
type DiscoveryMode = 'google' | 'websites';
type SourceFilter = 'all' | 'google_search' | 'website_scan';

const STORAGE_KEYS = {
  criteria: 'scoutsheet_criteria_v1',
  websites: 'scoutsheet_websites_v2',
  jobs: 'scoutsheet_jobs_v1',
};

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseUrlList(raw: string): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];

  const addCandidate = (candidate: string) => {
    const cleaned = candidate.trim().replace(/[),.;]+$/, '');
    if (!cleaned) return;
    const normalized = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      const key = parsed.toString().toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(parsed.toString());
      }
    } catch {
      // ignore non-URL tokens (e.g. markdown headings/labels)
    }
  };

  // Extract explicit http(s) URLs first (supports Markdown links, CSV, and prose)
  const explicitUrls = raw.match(/https?:\/\/[^\s"'<>)\]]+/gi) || [];
  if (explicitUrls.length > 0) {
    for (const url of explicitUrls) {
      addCandidate(url);
    }
    return unique;
  }

  // Fallback for bare domain lists (e.g. example.com, careers.company.de)
  const parts = raw
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  for (const part of parts) {
    if (part.includes('.')) {
      addCandidate(part);
    }
  }
  return unique;
}

function getHostnameLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function deduplicateJobs(existing: JobListing[], incoming: JobListing[]): JobListing[] {
  const seen = new Set(
    existing.map(
      (j) => `${j.companyName.toLowerCase()}::${j.jobName.toLowerCase()}::${j.applyLink.toLowerCase()}`
    )
  );
  const merged = [...existing];
  for (const job of incoming) {
    const key = `${job.companyName.toLowerCase()}::${job.jobName.toLowerCase()}::${job.applyLink.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(job);
    }
  }
  return merged;
}

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>('workbench');
  const [discoveryMode, setDiscoveryMode] = useState<DiscoveryMode>('google');

  const [criteria, setCriteria] = useState<SearchCriteria>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.criteria);
      return saved ? { ...DEFAULT_CRITERIA, ...JSON.parse(saved) } : DEFAULT_CRITERIA;
    } catch {
      return DEFAULT_CRITERIA;
    }
  });

  const [websitesText, setWebsitesText] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.websites);
      return saved ?? WAREHOUSE_100_SITES.join('\n');
    } catch {
      return WAREHOUSE_100_SITES.join('\n');
    }
  });

  const [jobs, setJobs] = useState<JobListing[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.jobs);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [groundingSources, setGroundingSources] = useState<GroundingSource[]>([]);
  const [scanResults, setScanResults] = useState<SiteScanResult[]>([]);
  const [useGoogleFallback, setUseGoogleFallback] = useState<boolean>(true);
  const [gamesMapData, setGamesMapData] = useState<GamesMapDirectoryResponse | null>(null);
  const [isLoadingGamesMap, setIsLoadingGamesMap] = useState(false);

  const [isSearchingGoogle, setIsSearchingGoogle] = useState(false);
  const [scanState, setScanState] = useState<'idle' | 'running' | 'paused'>('idle');
  const [scanProgress, setScanProgress] = useState({ completed: 0, total: 0 });
  const scanStopRef = useRef(false);
  const scanPauseRef = useRef(false);
  const scanNextIndexRef = useRef(0);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [needsSessionRefresh, setNeedsSessionRefresh] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isExportingXlsx, setIsExportingXlsx] = useState(false);

  const [tableFilter, setTableFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [onlyWithEmail, setOnlyWithEmail] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeJob, setActiveJob] = useState<JobListing | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.criteria, JSON.stringify(criteria));
    } catch {
      // ignore storage errors
    }
  }, [criteria]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.websites, websitesText);
    } catch {
      // ignore storage errors
    }
  }, [websitesText]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.jobs, JSON.stringify(jobs));
    } catch {
      // ignore storage errors
    }
  }, [jobs]);

  useEffect(() => {
    let cancelled = false;
    apiFetchJson<{ ok?: boolean; hasApiKey?: boolean }>('/api/health')
      .then((data) => {
        if (!cancelled) {
          setNeedsSessionRefresh(false);
          if (data && data.hasApiKey === false) {
            setErrorBanner(
              'GEMINI_API_KEY is missing on the server. Structured JobPosting pages still scan, while AI search/extraction requires GEMINI_API_KEY in Settings > Secrets or .env.'
            );
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setNeedsSessionRefresh(
            err instanceof ApiFetchError && err.kind === 'auth_redirect'
          );
          setErrorBanner(
            err instanceof Error
              ? err.message
              : 'Could not reach backend API server (/api/health).'
          );
        }
      });

    apiFetchJson<GamesMapDirectoryResponse>('/api/directories/gamesmap')
      .then((dir) => {
        if (!cancelled && dir && Array.isArray(dir.companies)) {
          setGamesMapData(dir);
        }
      })
      .catch(() => {
        // Ignore background prefetch failures; explicit click handles error UI.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const parsedWebsites = useMemo(() => parseUrlList(websitesText), [websitesText]);

  const filteredJobs = useMemo(() => {
    const query = tableFilter.trim().toLowerCase();
    return jobs.filter((job) => {
      if (sourceFilter === 'google_search' && job.sourceType !== 'google_search') return false;
      if (
        sourceFilter === 'website_scan' &&
        job.sourceType !== 'website_scan' &&
        job.sourceType !== 'site_fallback'
      ) {
        return false;
      }
      if (onlyWithEmail && !job.applyEmail) return false;
      if (!query) return true;
      const haystack = [
        job.companyName,
        job.website,
        job.jobName,
        job.applyEmail,
        job.applyLink,
        job.location,
        job.languageFit,
        job.jobDetails,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [jobs, tableFilter, sourceFilter, onlyWithEmail]);

  const jobsToExport = useMemo(() => {
    if (selectedIds.size > 0) {
      return jobs.filter((j) => selectedIds.has(j.id));
    }
    return filteredJobs;
  }, [jobs, filteredJobs, selectedIds]);

  const metrics = useMemo(() => {
    const withEmail = jobs.filter((j) => Boolean(j.applyEmail)).length;
    const withLink = jobs.filter((j) => isSafeHttpUrl(j.applyLink)).length;
    return {
      totalJobs: jobs.length,
      withEmail,
      withLink,
      sitesScanned: scanResults.length,
    };
  }, [jobs, scanResults]);

  const handleRunGoogleSearch = async () => {
    setErrorBanner(null);
    setNeedsSessionRefresh(false);
    setStatusMessage(null);
    setIsSearchingGoogle(true);

    try {
      const data = await apiFetchJson<{
        jobs?: JobListing[];
        groundingSources?: GroundingSource[];
      }>('/api/search/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ criteria, siteHints: parsedWebsites }),
      });

      const incoming: JobListing[] = Array.isArray(data.jobs) ? data.jobs : [];
      const sources: GroundingSource[] = Array.isArray(data.groundingSources)
        ? data.groundingSources
        : [];

      setGroundingSources(sources);
      setJobs((prev) => deduplicateJobs(prev, incoming));
      setStatusMessage(
        incoming.length > 0
          ? `Added ${incoming.length} job${incoming.length === 1 ? '' : 's'} from Google Search.`
          : 'Google Search completed with 0 matching openings. Try broadening keywords.'
      );
    } catch (err) {
      setNeedsSessionRefresh(
        err instanceof ApiFetchError && err.kind === 'auth_redirect'
      );
      setErrorBanner(err instanceof Error ? err.message : 'Google Search failed');
    } finally {
      setIsSearchingGoogle(false);
    }
  };

  const fetchOrGetGamesMap = async (): Promise<GamesMapDirectoryResponse | null> => {
    if (gamesMapData) return gamesMapData;
    setErrorBanner(null);
    setIsLoadingGamesMap(true);
    try {
      const data = await apiFetchJson<GamesMapDirectoryResponse>(
        '/api/directories/gamesmap'
      );
      setGamesMapData(data);
      return data;
    } catch (err) {
      setNeedsSessionRefresh(
        err instanceof ApiFetchError && err.kind === 'auth_redirect'
      );
      setErrorBanner(
        err instanceof Error ? err.message : 'Failed to load GamesMap.de directory'
      );
      return null;
    } finally {
      setIsLoadingGamesMap(false);
    }
  };

  const handleLoadGamesMapScope = async (
    scope: 'berlin' | 'careers' | 'all' | 'export',
    autoScan = false
  ) => {
    const data = await fetchOrGetGamesMap();
    if (!data) return;

    if (scope === 'export') {
      downloadGamesMapDirectoryXlsx(data.companies);
      setStatusMessage(
        `Exported ${data.companies.length} GamesMap.de companies with websites & career pages to Excel.`
      );
      return;
    }

    const filtered =
      scope === 'berlin'
        ? data.companies.filter(
            (c) =>
              c.city.toLowerCase().includes('berlin') ||
              c.state.toLowerCase().includes('berlin')
          )
        : scope === 'careers'
          ? data.companies.filter((c) => Boolean(c.careerUrl))
          : data.companies;

    const urls = Array.from(new Set(filtered.map((c) => c.scanUrl).filter(Boolean)));
    setWebsitesText(urls.join('\n'));
    setDiscoveryMode('websites');
    const gamePreset = SEARCH_PRESETS.find((p) => p.label.includes('Game Dev'));
    if (gamePreset) {
      setCriteria(gamePreset.criteria);
    }
    const label =
      scope === 'berlin'
        ? 'Berlin GamesMap companies'
        : scope === 'careers'
          ? 'GamesMap direct career/job pages'
          : 'All Germany GamesMap websites';

    if (autoScan && scanState === 'idle' && urls.length > 0) {
      setErrorBanner(null);
      setScanResults([]);
      setScanProgress({ completed: 0, total: urls.length });
      scanNextIndexRef.current = 0;
      setStatusMessage(
        `Scanning ${urls.length} URLs (${label}) from gamesmap.de/en...`
      );
      await runWebsiteScanLoop(urls, 0, gamePreset?.criteria);
      return;
    }

    setStatusMessage(
      `Loaded ${urls.length} URLs (${label}) from gamesmap.de/en. Ready to scan for open jobs.`
    );
  };

  const runWebsiteScanLoop = async (
    urls: string[],
    startIndex: number,
    overrideCriteria?: SearchCriteria
  ) => {
    const activeCriteria = overrideCriteria ?? criteria;
    const BATCH_SIZE = 5;
    scanStopRef.current = false;
    scanPauseRef.current = false;
    setScanState('running');

    for (let i = startIndex; i < urls.length; i += BATCH_SIZE) {
      if (scanStopRef.current) {
        setScanState('idle');
        setStatusMessage(`Website scan stopped at ${i} of ${urls.length} websites.`);
        return;
      }

      if (scanPauseRef.current) {
        scanNextIndexRef.current = i;
        setScanState('paused');
        setStatusMessage(`Website scan paused at ${i} of ${urls.length} websites.`);
        return;
      }

      const batch = urls.slice(i, i + BATCH_SIZE);
      try {
        const data = await apiFetchJson<{
          results?: SiteScanResult[];
          jobs?: JobListing[];
        }>('/api/search/scan-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            urls: batch,
            criteria: activeCriteria,
            useGoogleFallbackForBlocked: useGoogleFallback,
          }),
        });

        setNeedsSessionRefresh(false);
        const batchResults: SiteScanResult[] = Array.isArray(data.results) ? data.results : [];
        const batchJobs: JobListing[] = Array.isArray(data.jobs) ? data.jobs : [];

        setScanResults((prev) => [...prev, ...batchResults]);
        if (batchJobs.length > 0) {
          setJobs((prev) => deduplicateJobs(prev, batchJobs));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Batch error';
        setErrorBanner(msg);
        const isTransportStop =
          err instanceof ApiFetchError &&
          (err.kind === 'auth_redirect' || err.kind === 'static_host' || err.kind === 'warmup');

        if (err instanceof ApiFetchError && err.kind === 'auth_redirect') {
          setNeedsSessionRefresh(true);
        }

        const failedResults: SiteScanResult[] = batch.map((u) => ({
          url: u,
          status: 'error',
          message: msg,
          jobsFound: 0,
          jobs: [],
        }));
        setScanResults((prev) => [...prev, ...failedResults]);

        if (isTransportStop) {
          scanNextIndexRef.current = i;
          setScanState('paused');
          return;
        }
      }

      const doneCount = Math.min(i + batch.length, urls.length);
      scanNextIndexRef.current = doneCount;
      setScanProgress({ completed: doneCount, total: urls.length });
    }

    setScanState('idle');
    setStatusMessage(`Completed scanning ${urls.length} website${urls.length === 1 ? '' : 's'}.`);
  };

  const handleStartWebsiteScan = async () => {
    if (parsedWebsites.length === 0) {
      setErrorBanner('Paste at least one website URL before scanning.');
      return;
    }
    setErrorBanner(null);
    setStatusMessage(null);
    setScanResults([]);
    setScanProgress({ completed: 0, total: parsedWebsites.length });
    scanNextIndexRef.current = 0;
    await runWebsiteScanLoop(parsedWebsites, 0);
  };

  const handleResumeScan = async () => {
    setErrorBanner(null);
    await runWebsiteScanLoop(parsedWebsites, scanNextIndexRef.current);
  };

  const handlePauseScan = () => {
    scanPauseRef.current = true;
  };

  const handleStopScan = () => {
    scanStopRef.current = true;
    scanPauseRef.current = false;
  };

  const handleUploadWebsiteFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const extracted = parseUrlList(text);
    if (extracted.length > 0) {
      setWebsitesText(extracted.join('\n'));
      setStatusMessage(`Loaded ${extracted.length} unique URLs from ${file.name}.`);
      setErrorBanner(null);
    } else {
      setErrorBanner(`No valid URLs found in ${file.name}.`);
    }
    e.target.value = '';
  };

  const handleExportXlsx = async () => {
    if (jobsToExport.length === 0) return;
    setErrorBanner(null);
    setIsExportingXlsx(true);
    try {
      await downloadJobsXlsx(jobsToExport);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Excel export failed');
    } finally {
      setIsExportingXlsx(false);
    }
  };

  const handleExportCsv = () => {
    if (jobsToExport.length === 0) return;
    downloadJobsCsv(jobsToExport);
  };

  const toggleSelectAllFiltered = () => {
    const filteredIds = filteredJobs.map((j) => j.id);
    const allSelected =
      filteredIds.length > 0 && filteredIds.every((id) => selectedIds.has(id));
    if (allSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of filteredIds) next.delete(id);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of filteredIds) next.add(id);
        return next;
      });
    }
  };

  const toggleRowSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleRemoveSelected = () => {
    if (selectedIds.size === 0) return;
    setJobs((prev) => prev.filter((j) => !selectedIds.has(j.id)));
    setSelectedIds(new Set());
  };

  const handleClearAllJobs = () => {
    setJobs([]);
    setSelectedIds(new Set());
    setGroundingSources([]);
    setStatusMessage('Cleared collected jobs from the sheet.');
  };

  const allFilteredSelected =
    filteredJobs.length > 0 && filteredJobs.every((j) => selectedIds.has(j.id));

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-slate-900">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="bg-white border-b border-slate-200 px-6 py-3.5 sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-8">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              setActiveView('workbench');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            ScoutSheet
          </a>

          <nav className="flex items-center gap-6 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveView('workbench')}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                activeView === 'workbench'
                  ? 'border-blue-700 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Job Workbench
            </button>
            <button
              type="button"
              onClick={() => setActiveView('scan_log')}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                activeView === 'scan_log'
                  ? 'border-blue-700 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Site Scan Log ({scanResults.length})
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleExportXlsx}
              disabled={jobsToExport.length === 0 || isExportingXlsx}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              {isExportingXlsx ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-3.5 h-3.5" />
              )}
              Download Sheet ({jobsToExport.length})
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6">
        {errorBanner && (
          <div
            role="alert"
            className="mb-5 px-4 py-3 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between gap-4 text-sm text-red-800"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{errorBanner}</span>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {needsSessionRefresh && (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="px-2.5 py-1 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-md whitespace-nowrap"
                >
                  Refresh Session
                </button>
              )}
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="text-xs font-medium text-red-700 hover:underline whitespace-nowrap"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {statusMessage && (
          <div className="mb-5 px-4 py-3 bg-white border border-slate-200 rounded-lg flex items-center justify-between gap-4 text-sm text-slate-700">
            <div className="flex items-center gap-2.5 min-w-0">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{statusMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 whitespace-nowrap shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeView === 'workbench' ? (
          <div className="flex flex-col lg:flex-row items-start gap-6">
            {/* Left Configuration & Discovery Sidebar */}
            <aside className="w-full lg:w-[380px] shrink-0 bg-white border border-slate-200 rounded-xl p-5 space-y-6">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h1 className="font-display text-base font-semibold text-slate-900">
                    Search Profile
                  </h1>
                  <button
                    type="button"
                    onClick={() => setCriteria(DEFAULT_CRITERIA)}
                    className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
                  >
                    Reset Default
                  </button>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Target keywords, primary city, and language/student requirements.
                </p>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {SEARCH_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setCriteria(preset.criteria);
                        const packId = preset.label.includes('Game Dev')
                          ? 'gamedev_tech_200'
                          : preset.label.includes('Tech')
                            ? 'tech_95'
                            : 'warehouse_100';
                        const pack = SITE_DIRECTORY_PACKS.find((p) => p.id === packId);
                        if (pack) {
                          setWebsitesText(pack.urls.join('\n'));
                          setStatusMessage(
                            `Switched profile to "${preset.label}" and loaded ${pack.urls.length} matching websites.`
                          );
                        }
                      }}
                      className="px-2.5 py-1 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 hover:text-slate-900 rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="mt-4 space-y-3.5">
                  <div>
                    <label
                      htmlFor="keywords-input"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Job Keywords
                    </label>
                    <input
                      id="keywords-input"
                      type="text"
                      value={criteria.keywords}
                      onChange={(e) =>
                        setCriteria((prev) => ({ ...prev, keywords: e.target.value }))
                      }
                      placeholder="e.g. Warehouse, Lagerhelfer, Kommissionierer, Werkstudent"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Automatically expands English &amp; German SEO job terms (e.g. Lagerhelfer, Verpacker, Werkstudent, Spieleentwickler).
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="location-input"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Primary Location
                    </label>
                    <input
                      id="location-input"
                      type="text"
                      value={criteria.location}
                      onChange={(e) =>
                        setCriteria((prev) => ({ ...prev, location: e.target.value }))
                      }
                      placeholder="e.g. Berlin"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="profile-input"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Candidate Profile & Language
                    </label>
                    <textarea
                      id="profile-input"
                      rows={2}
                      value={criteria.candidateProfile}
                      onChange={(e) =>
                        setCriteria((prev) => ({ ...prev, candidateProfile: e.target.value }))
                      }
                      placeholder="e.g. Student, English or German A2 level"
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 resize-none"
                    />
                  </div>

                  <div>
                    <span className="block text-xs font-medium text-slate-700 mb-1.5">
                      Employment Preference
                    </span>
                    <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                      {[
                        { id: 'all', label: 'All Types' },
                        { id: 'student_parttime', label: 'Student / Part-Time' },
                        { id: 'minijob', label: 'Minijob' },
                        { id: 'fulltime', label: 'Full-Time' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            setCriteria((prev) => ({
                              ...prev,
                              jobType: opt.id as SearchCriteria['jobType'],
                            }))
                          }
                          className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                            criteria.jobType === opt.id
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="border-t border-slate-200 pt-5">
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setDiscoveryMode('google')}
                    className={`px-3 py-2 text-xs font-medium rounded-md transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap ${
                      discoveryMode === 'google'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Search className="w-3.5 h-3.5" />
                    Search Google
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiscoveryMode('websites')}
                    className={`px-3 py-2 text-xs font-medium rounded-md transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap ${
                      discoveryMode === 'websites'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Globe className="w-3.5 h-3.5" />
                    Scan Websites ({parsedWebsites.length})
                  </button>
                </div>

                {discoveryMode === 'google' ? (
                  <div className="mt-4 space-y-3.5">
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Searches Google across Berlin job boards and prioritizes your active{' '}
                      <span className="font-semibold text-slate-800 tabular-nums">
                        {parsedWebsites.length}
                      </span>{' '}
                      loaded company sites. Switch directory pack below:
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {SITE_DIRECTORY_PACKS.map((pack) => (
                        <button
                          key={pack.id}
                          type="button"
                          onClick={() => {
                            setWebsitesText(pack.urls.join('\n'));
                            setStatusMessage(`Loaded ${pack.urls.length} sites (${pack.label}).`);
                          }}
                          className="px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          {pack.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        disabled={isLoadingGamesMap}
                        onClick={() => handleLoadGamesMapScope('berlin')}
                        className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        {`GamesMap Berlin (${gamesMapData?.berlinCount ?? 335})`}
                      </button>
                      <button
                        type="button"
                        disabled={isLoadingGamesMap}
                        onClick={() => handleLoadGamesMapScope('all')}
                        className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        {`GamesMap DE (${(gamesMapData?.withWebsitesCount ?? 1744).toLocaleString()})`}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={handleRunGoogleSearch}
                      disabled={isSearchingGoogle || !criteria.keywords.trim()}
                      className="w-full px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                      {isSearchingGoogle ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Searching Google...
                        </>
                      ) : (
                        <>
                          <Search className="w-4 h-4" />
                          Find Jobs via Google Search
                        </>
                      )}
                    </button>

                    {groundingSources.length > 0 && (
                      <div className="pt-2 border-t border-slate-200">
                        <div className="text-xs font-medium text-slate-700 mb-2">
                          Sources Checked ({groundingSources.length})
                        </div>
                        <ul className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                          {groundingSources.map((src) => (
                            <li key={src.uri} className="text-xs truncate">
                              <a
                                href={src.uri}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-700 hover:underline inline-flex items-center gap-1"
                              >
                                <ExternalLink className="w-3 h-3 shrink-0" />
                                <span className="truncate">{src.title}</span>
                              </a>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="mt-4 space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="websites-textarea"
                        className="text-xs font-medium text-slate-700"
                      >
                        Website URLs & Directories
                      </label>
                      <div>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".txt,.csv,.md"
                          onChange={handleUploadWebsiteFile}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="text-xs font-medium text-slate-600 hover:text-slate-900 flex items-center gap-1 whitespace-nowrap"
                        >
                          <Upload className="w-3 h-3" />
                          Import .txt / .csv / .md
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {SITE_DIRECTORY_PACKS.map((pack) => (
                        <button
                          key={pack.id}
                          type="button"
                          title={pack.description}
                          onClick={() => {
                            setWebsitesText(pack.urls.join('\n'));
                            setStatusMessage(`Loaded ${pack.urls.length} URLs (${pack.label}).`);
                          }}
                          className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          {pack.label}
                        </button>
                      ))}
                    </div>

                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800">
                          GamesMap.de Live Directory
                        </span>
                        <span className="text-[11px] text-slate-500 tabular-nums">
                          {gamesMapData
                            ? `${gamesMapData.withWebsitesCount.toLocaleString()} sites · ${gamesMapData.withCareerUrlCount} job pages`
                            : '1,744 sites · 325 job pages'}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          disabled={isLoadingGamesMap}
                          onClick={() => handleLoadGamesMapScope('berlin')}
                          className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          {isLoadingGamesMap
                            ? 'Loading...'
                            : `Berlin (${gamesMapData?.berlinCount ?? 335})`}
                        </button>
                        <button
                          type="button"
                          disabled={isLoadingGamesMap}
                          onClick={() => handleLoadGamesMapScope('careers')}
                          className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          {`Direct Job Pages (${gamesMapData?.withCareerUrlCount ?? 325})`}
                        </button>
                        <button
                          type="button"
                          disabled={isLoadingGamesMap}
                          onClick={() => handleLoadGamesMapScope('all')}
                          className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          {`Load All (${(gamesMapData?.withWebsitesCount ?? 1744).toLocaleString()})`}
                        </button>
                        <button
                          type="button"
                          disabled={isLoadingGamesMap}
                          onClick={() => handleLoadGamesMapScope('export')}
                          className="px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          Export Directory (.xlsx)
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={isLoadingGamesMap || scanState !== 'idle'}
                        onClick={() => handleLoadGamesMapScope('all', true)}
                        className="w-full px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-md transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                      >
                        <Globe className="w-3.5 h-3.5" />
                        {`Scan All ${(gamesMapData?.withWebsitesCount ?? 1744).toLocaleString()} GamesMap.de Companies`}
                      </button>
                    </div>

                    <textarea
                      id="websites-textarea"
                      rows={7}
                      value={websitesText}
                      onChange={(e) => setWebsitesText(e.target.value)}
                      placeholder="Paste 100+ company websites, career URLs, or Markdown directory links..."
                      className="w-full px-3 py-2 font-mono text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />

                    <div className="flex items-center justify-between text-xs text-slate-500 tabular-nums">
                      <span>{parsedWebsites.length} unique websites ready</span>
                      <button
                        type="button"
                        onClick={() => setWebsitesText('')}
                        className="text-slate-500 hover:text-slate-900"
                      >
                        Clear list
                      </button>
                    </div>

                    <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useGoogleFallback}
                        onChange={(e) => setUseGoogleFallback(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      <span>
                        Use Google site index fallback if a website blocks automated scraping or
                        uses client-side rendering
                      </span>
                    </label>

                    {scanState !== 'idle' && (
                      <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                        <div className="flex items-center justify-between text-xs font-medium text-slate-700 tabular-nums">
                          <span>
                            {scanState === 'paused' ? 'Paused' : 'Scanning websites...'}
                          </span>
                          <span>
                            {scanProgress.completed} / {scanProgress.total}
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-blue-700 transition-all duration-200"
                            style={{
                              width: `${
                                scanProgress.total > 0
                                  ? Math.round((scanProgress.completed / scanProgress.total) * 100)
                                  : 0
                              }%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      {scanState === 'idle' && (
                        <button
                          type="button"
                          onClick={handleStartWebsiteScan}
                          disabled={parsedWebsites.length === 0}
                          className="flex-1 px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                        >
                          <Play className="w-4 h-4" />
                          Scan {parsedWebsites.length} Websites
                        </button>
                      )}

                      {scanState === 'running' && (
                        <>
                          <button
                            type="button"
                            onClick={handlePauseScan}
                            className="flex-1 px-3 py-2.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                          >
                            <Pause className="w-3.5 h-3.5" />
                            Pause
                          </button>
                          <button
                            type="button"
                            onClick={handleStopScan}
                            className="px-3 py-2.5 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 rounded-lg transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                          >
                            <Square className="w-3.5 h-3.5" />
                            Stop
                          </button>
                        </>
                      )}

                      {scanState === 'paused' && (
                        <>
                          <button
                            type="button"
                            onClick={handleResumeScan}
                            className="flex-1 px-3 py-2.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                          >
                            <Play className="w-3.5 h-3.5" />
                            Resume Scan
                          </button>
                          <button
                            type="button"
                            onClick={handleStopScan}
                            className="px-3 py-2.5 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 rounded-lg transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                          >
                            <Square className="w-3.5 h-3.5" />
                            Stop
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </aside>

            {/* Right Spreadsheet Results Viewport */}
            <section className="flex-1 min-w-0 bg-white border border-slate-200 rounded-xl overflow-hidden">
              {/* Summary Metrics Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200">
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500">Matching Jobs</div>
                  <div className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
                    {metrics.totalJobs}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500">With Apply Email</div>
                  <div className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
                    {metrics.withEmail}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500">With Apply Link</div>
                  <div className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
                    {metrics.withLink}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500">Websites Scanned</div>
                  <div className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
                    {metrics.sitesScanned}
                  </div>
                </div>
              </div>

              {/* Filter & Sheet Action Toolbar */}
              <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
                  <div className="relative flex-1 max-w-xs min-w-[180px]">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={tableFilter}
                      onChange={(e) => setTableFilter(e.target.value)}
                      placeholder="Filter company, job, district, email..."
                      className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600"
                    />
                  </div>

                  <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
                    {[
                      { id: 'all', label: 'All' },
                      { id: 'google_search', label: 'Google' },
                      { id: 'website_scan', label: 'Websites' },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setSourceFilter(tab.id as SourceFilter)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                          sourceFilter === tab.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={onlyWithEmail}
                      onChange={(e) => setOnlyWithEmail(e.target.checked)}
                      className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                    />
                    Has Email
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={handleRemoveSelected}
                      className="px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Selected ({selectedIds.size})
                    </button>
                  )}

                  {jobs.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearAllJobs}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      Clear Sheet
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleExportCsv}
                    disabled={jobsToExport.length === 0}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download CSV
                  </button>

                  <button
                    type="button"
                    onClick={handleExportXlsx}
                    disabled={jobsToExport.length === 0 || isExportingXlsx}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Download Excel (.xlsx)
                  </button>
                </div>
              </div>

              {/* Live Scan Activity Strip (visible whenever scanning or after scan runs) */}
              {(scanState !== 'idle' || scanResults.length > 0) && (
                <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5 text-slate-700 tabular-nums">
                    {scanState === 'running' && (
                      <Loader2 className="w-3.5 h-3.5 text-blue-700 animate-spin shrink-0" />
                    )}
                    <span className="font-medium">
                      {scanState === 'running'
                        ? `Scanning ${scanProgress.completed} / ${scanProgress.total} websites...`
                        : scanState === 'paused'
                          ? `Scan paused at ${scanProgress.completed} / ${scanProgress.total} websites`
                          : `Scanned ${scanResults.length} website${scanResults.length === 1 ? '' : 's'}`}
                    </span>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span>
                      {scanResults.filter((r) => r.status === 'ok').length} matched
                    </span>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span>{jobs.length} total jobs in sheet</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveView('scan_log')}
                    className="font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
                  >
                    View Full Scan Log ({scanResults.length})
                  </button>
                </div>
              )}

              {/* Table Content / Loading / Live Scan Feed / Empty States */}
              {isSearchingGoogle && jobs.length === 0 ? (
                <div className="p-6 space-y-3">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="h-11 bg-slate-100 rounded-md animate-pulse"
                    />
                  ))}
                </div>
              ) : filteredJobs.length === 0 && (scanState !== 'idle' || scanResults.length > 0) && jobs.length === 0 ? (
                <div className="divide-y divide-slate-200">
                  <div className="px-5 py-4 bg-white flex items-center justify-between gap-4">
                    <div>
                      <h2 className="font-display text-sm font-semibold text-slate-900">
                        {scanState === 'running'
                          ? 'Scanning websites — matching jobs will appear here automatically'
                          : 'Scan finished — review site status below'}
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-500">
                        Live per-site scan progress. Any extracted job rows appear in this table as soon as a site matches your criteria.
                      </p>
                    </div>
                  </div>
                  <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-100 text-xs">
                    {scanResults
                      .slice()
                      .reverse()
                      .slice(0, 30)
                      .map((entry, idx) => (
                        <div
                          key={`${entry.url}-${idx}`}
                          className="px-5 py-2.5 flex items-center justify-between gap-4"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-mono text-slate-800 truncate">{entry.url}</div>
                            <div className="mt-0.5 text-slate-500 truncate">{entry.message}</div>
                          </div>
                          <span
                            className={`font-medium whitespace-nowrap shrink-0 ${
                              entry.status === 'ok'
                                ? 'text-emerald-700'
                                : entry.status === 'blocked'
                                  ? 'text-amber-700'
                                  : entry.status === 'error'
                                    ? 'text-red-700'
                                    : 'text-slate-500'
                            }`}
                          >
                            {entry.status === 'ok'
                              ? `${entry.jobsFound} matched`
                              : entry.status === 'no_jobs'
                                ? 'No match'
                                : entry.status === 'blocked'
                                  ? 'Blocked'
                                  : 'Error'}
                          </span>
                        </div>
                      ))}
                  </div>
                </div>
              ) : filteredJobs.length === 0 ? (
                <div className="px-6 py-16 text-center max-w-lg mx-auto">
                  <h2 className="font-display text-lg font-semibold text-slate-900 text-balance">
                    {jobs.length === 0
                      ? 'Ready to build your job application sheet'
                      : 'No rows match your current table filter'}
                  </h2>
                  <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                    {jobs.length === 0
                      ? 'Run a live Google Search or scan our built-in 100 warehouse portals, ~200 game dev & tech career pages, or all 1,744 GamesMap.de companies. Every match populates this sheet for Excel or CSV export.'
                      : 'Clear or adjust the search box or source filter above to view all collected jobs.'}
                  </p>
                  {jobs.length === 0 && (
                    <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={handleRunGoogleSearch}
                        disabled={isSearchingGoogle}
                        className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap"
                      >
                        <Search className="w-3.5 h-3.5" />
                        Run Google Search Now
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDiscoveryMode('websites');
                          handleStartWebsiteScan();
                        }}
                        disabled={scanState !== 'idle'}
                        className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap"
                      >
                        <Globe className="w-3.5 h-3.5" />
                        Scan Loaded Sites ({parsedWebsites.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => handleLoadGamesMapScope('all', true)}
                        disabled={isLoadingGamesMap || scanState !== 'idle'}
                        className="px-4 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap"
                      >
                        <Globe className="w-3.5 h-3.5" />
                        {isLoadingGamesMap
                          ? 'Loading GamesMap.de...'
                          : `Scan GamesMap.de (${(gamesMapData?.withWebsitesCount ?? 1744).toLocaleString()} Companies)`}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleLoadGamesMapScope('export')}
                        disabled={isLoadingGamesMap}
                        className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        Download GamesMap.de (.xlsx)
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                        <th className="py-2.5 pl-4 pr-2 w-9">
                          <input
                            type="checkbox"
                            aria-label="Select all visible rows"
                            checked={allFilteredSelected}
                            onChange={toggleSelectAllFiltered}
                            className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                          />
                        </th>
                        <th className="py-2.5 px-3 min-w-[150px]">Company Name</th>
                        <th className="py-2.5 px-3 min-w-[140px]">Website</th>
                        <th className="py-2.5 px-3 min-w-[220px]">Job Name</th>
                        <th className="py-2.5 px-3 min-w-[200px]">Where to Apply (Email / Link)</th>
                        <th className="py-2.5 px-3 min-w-[260px]">Job Details</th>
                        <th className="py-2.5 pl-2 pr-4 w-9">
                          <span className="sr-only">Inspect</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-xs">
                      {filteredJobs.map((job) => {
                        const isSelected = selectedIds.has(job.id);
                        return (
                          <tr
                            key={job.id}
                            onClick={() => setActiveJob(job)}
                            className={`cursor-pointer transition-colors ${
                              isSelected ? 'bg-blue-50/50 hover:bg-blue-50' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td
                              className="py-3 pl-4 pr-2 align-top"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                aria-label={`Select ${job.jobName} at ${job.companyName}`}
                                checked={isSelected}
                                onChange={() => toggleRowSelection(job.id)}
                                className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                              />
                            </td>
                            <td className="py-3 px-3 align-top font-semibold text-slate-900">
                              {job.companyName}
                            </td>
                            <td
                              className="py-3 px-3 align-top"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {isSafeHttpUrl(job.website) ? (
                                <a
                                  href={job.website}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-mono text-slate-600 hover:text-blue-700 hover:underline inline-flex items-center gap-1 max-w-[170px]"
                                >
                                  <span className="truncate">{getHostnameLabel(job.website)}</span>
                                  <ExternalLink className="w-3 h-3 shrink-0" />
                                </a>
                              ) : (
                                <span className="text-slate-500">{job.website}</span>
                              )}
                            </td>
                            <td className="py-3 px-3 align-top">
                              <div className="font-semibold text-slate-900">{job.jobName}</div>
                              <div className="mt-1 text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5">
                                <span>{job.location}</span>
                                <span aria-hidden="true">·</span>
                                <span>{job.languageFit}</span>
                              </div>
                            </td>
                            <td
                              className="py-3 px-3 align-top space-y-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {job.applyEmail && (
                                <div>
                                  <a
                                    href={`mailto:${job.applyEmail}`}
                                    className="font-mono text-emerald-700 hover:underline inline-flex items-center gap-1 max-w-[210px]"
                                  >
                                    <Mail className="w-3 h-3 shrink-0" />
                                    <span className="truncate">{job.applyEmail}</span>
                                  </a>
                                </div>
                              )}
                              {isSafeHttpUrl(job.applyLink) && (
                                <div>
                                  <a
                                    href={job.applyLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-blue-700 hover:underline font-medium inline-flex items-center gap-1 whitespace-nowrap"
                                  >
                                    Apply Portal
                                    <ExternalLink className="w-3 h-3 shrink-0" />
                                  </a>
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-3 align-top text-slate-600 leading-relaxed max-w-sm">
                              <p className="line-clamp-2">{job.jobDetails}</p>
                            </td>
                            <td className="py-3 pl-2 pr-4 align-top text-slate-400">
                              <ChevronRight className="w-4 h-4" />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        ) : (
          /* Site Scan Log View */
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-base font-semibold text-slate-900">
                  Website Scan Audit Log
                </h1>
                <p className="mt-0.5 text-xs text-slate-500">
                  Per-site crawl status, careers page discovery, and extracted job counts.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveView('workbench')}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Back to Workbench
              </button>
            </div>

            {scanResults.length === 0 ? (
              <div className="px-6 py-14 text-center text-sm text-slate-500">
                No websites scanned yet. Switch to the Scan Websites tab on the workbench to scan
                your loaded 100+ warehouse or ~200 game dev &amp; tech company URLs.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                      <th className="py-2.5 px-5">Target Website</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Jobs Found</th>
                      <th className="py-2.5 px-4">Careers Subpage Checked</th>
                      <th className="py-2.5 px-5">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {scanResults.map((entry, idx) => (
                      <tr key={`${entry.url}-${idx}`} className="hover:bg-slate-50">
                        <td className="py-3 px-5 font-mono text-slate-800 max-w-xs truncate">
                          {isSafeHttpUrl(entry.url) ? (
                            <a
                              href={entry.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:text-blue-700 hover:underline"
                            >
                              {entry.url}
                            </a>
                          ) : (
                            entry.url
                          )}
                        </td>
                        <td className="py-3 px-4 font-medium whitespace-nowrap">
                          {entry.status === 'ok' && (
                            <span className="text-emerald-700">Matched</span>
                          )}
                          {entry.status === 'no_jobs' && (
                            <span className="text-slate-600">No Matches</span>
                          )}
                          {entry.status === 'blocked' && (
                            <span className="text-amber-700">Blocked / Fallback</span>
                          )}
                          {entry.status === 'error' && (
                            <span className="text-red-700">Error</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {entry.jobsFound}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-500 max-w-xs truncate">
                          {entry.careersPageChecked || 'Direct page'}
                        </td>
                        <td className="py-3 px-5 text-slate-600">{entry.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>

      <JobDetailDrawer
        job={activeJob}
        onClose={() => setActiveJob(null)}
        onRemove={(id) => {
          setJobs((prev) => prev.filter((j) => j.id !== id));
          setSelectedIds((prev) => {
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }}
      />
    </div>
  );
}
