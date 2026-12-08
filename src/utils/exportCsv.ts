import type { JobListing } from '../types/job';

function escapeCsvCell(value: string): string {
  const cleaned = (value || '').replace(/\r?\n/g, ' ').trim();
  const safe = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function formatWhereToApply(job: JobListing): string {
  const email = (job.applyEmail || '').trim();
  const link = (job.applyLink || '').trim();
  if (email && link) return `${email} | ${link}`;
  return email || link || job.website;
}

export function downloadJobsCsv(jobs: JobListing[]): void {
  const headers = [
    'Company Name',
    'Website',
    'Job Name',
    'Apply Email',
    'Apply Link',
    'Where to Apply (Email / Link)',
    'Location',
    'Language & Student Fit',
    'Job Details',
  ];

  const rows = jobs.map((job) =>
    [
      escapeCsvCell(job.companyName),
      escapeCsvCell(job.website),
      escapeCsvCell(job.jobName),
      escapeCsvCell(job.applyEmail),
      escapeCsvCell(job.applyLink),
      escapeCsvCell(formatWhereToApply(job)),
      escapeCsvCell(job.location),
      escapeCsvCell(job.languageFit),
      escapeCsvCell(job.jobDetails),
    ].join(',')
  );

  // UTF-8 BOM ensures Excel opens German characters (ä, ö, ü, ß) cleanly
  const csvContent = '\uFEFF' + [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = `scoutsheet-jobs-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function downloadJobsXlsx(jobs: JobListing[]): Promise<void> {
  const response = await fetch('/api/export/xlsx', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobs }),
  });

  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    let message = `Export failed (HTTP ${response.status})`;
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.error) message = parsed.error;
    } catch {
      if (raw.trimStart().startsWith('<')) {
        message = `Export endpoint returned HTML (HTTP ${response.status}). Make sure the backend server is running.`;
      }
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `scoutsheet-jobs-${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
