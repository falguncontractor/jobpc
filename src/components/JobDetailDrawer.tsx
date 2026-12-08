import { Check, Copy, ExternalLink, Mail, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { JobListing } from '../types/job';

interface JobDetailDrawerProps {
  job: JobListing | null;
  onClose: () => void;
  onRemove: (id: string) => void;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function JobDetailDrawer({ job, onClose, onRemove }: JobDetailDrawerProps) {
  const [copiedField, setCopiedField] = useState<'email' | 'link' | null>(null);

  if (!job) return null;

  const handleCopy = async (text: string, field: 'email' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const sourceLabel =
    job.sourceType === 'google_search'
      ? 'Google Search'
      : job.sourceType === 'site_fallback'
        ? 'Site Index Fallback'
        : 'Direct Website Scan';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/30 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-job-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white h-full border-l border-slate-200 flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-slate-200">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 truncate">{job.companyName}</p>
            <h2
              id="drawer-job-title"
              className="mt-1 text-lg font-semibold text-slate-900 leading-snug"
            >
              {job.jobName}
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>{job.location}</span>
              <span aria-hidden="true">·</span>
              <span>{job.languageFit}</span>
              <span aria-hidden="true">·</span>
              <span>{sourceLabel}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close job details"
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
          <div>
            <h3 className="text-xs font-semibold text-slate-500 tracking-wide">
              Job Details
            </h3>
            <p className="mt-2 text-sm text-slate-700 leading-relaxed whitespace-pre-line">
              {job.jobDetails}
            </p>
          </div>

          <div className="border-t border-slate-200 pt-5 space-y-4">
            <h3 className="text-xs font-semibold text-slate-500 tracking-wide">
              Where to Apply
            </h3>

            {job.applyEmail ? (
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs text-slate-500">Application Email</div>
                  <a
                    href={`mailto:${job.applyEmail}`}
                    className="mt-0.5 block font-mono text-xs text-blue-700 hover:underline truncate"
                  >
                    {job.applyEmail}
                  </a>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(job.applyEmail, 'email')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {copiedField === 'email' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy Email
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
                No direct email address listed on the page. Apply via the portal link below.
              </div>
            )}

            {isSafeHttpUrl(job.applyLink) && (
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-500">Application Link</span>
                  <button
                    type="button"
                    onClick={() => handleCopy(job.applyLink, 'link')}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    {copiedField === 'link' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy Link
                      </>
                    )}
                  </button>
                </div>
                <p className="font-mono text-xs text-slate-700 break-all">{job.applyLink}</p>
              </div>
            )}

            {isSafeHttpUrl(job.website) && (
              <div className="text-xs text-slate-500 flex items-center justify-between gap-3 pt-1">
                <span>Company Website</span>
                <a
                  href={job.website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-slate-700 hover:text-blue-700 hover:underline truncate max-w-[260px]"
                >
                  {job.website}
                </a>
              </div>
            )}
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              onRemove(job.id);
              onClose();
            }}
            className="px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Remove Row
          </button>

          <div className="flex items-center gap-2.5">
            {job.applyEmail && (
              <a
                href={`mailto:${job.applyEmail}?subject=${encodeURIComponent(`Application: ${job.jobName}`)}`}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Mail className="w-3.5 h-3.5" />
                Email Apply
              </a>
            )}
            {isSafeHttpUrl(job.applyLink) && (
              <a
                href={job.applyLink}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                Open Apply Link
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
