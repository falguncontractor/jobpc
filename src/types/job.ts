export interface SearchCriteria {
  keywords: string;
  location: string;
  candidateProfile: string;
  jobType: 'all' | 'student_parttime' | 'minijob' | 'fulltime';
}

export interface JobListing {
  id: string;
  companyName: string;
  website: string;
  jobName: string;
  applyEmail: string;
  applyLink: string;
  jobDetails: string;
  location: string;
  languageFit: string;
  sourceType: 'google_search' | 'website_scan' | 'site_fallback';
  sourceUrl: string;
  foundAt: string;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface SiteScanResult {
  url: string;
  status: 'ok' | 'no_jobs' | 'blocked' | 'error';
  message: string;
  jobsFound: number;
  jobs: JobListing[];
  careersPageChecked?: string;
}
