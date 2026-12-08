import type { SearchCriteria } from '../types/job';

export const DEFAULT_CRITERIA: SearchCriteria = {
  keywords: 'Warehouse, Logistics, Lagerhelfer, Kommissionierer, Packer',
  location: 'Berlin',
  candidateProfile: 'Student, English or German A2 level, part-time / Werkstudent / Minijob',
  jobType: 'student_parttime',
};

export const BERLIN_WAREHOUSE_STARTER_SITES: string[] = [
  'https://www.amazon.jobs/en/locations/berlin-germany',
  'https://careers.dhl.com/eu/en/search-results?keywords=Warehouse&location=Berlin',
  'https://jobs.zalando.com/en/jobs/?location=Berlin',
  'https://www.hellofresh.de/careers',
  'https://picnic.app/de/karriere/',
  'https://www.goflink.com/en/careers/',
  'https://www.zenfulfillment.com/karriere/',
  'https://www.rhenus.group/de/de/karriere/',
  'https://jobs.kuehne-nagel.com/global/en',
  'https://www.dbschenker.com/de-de/karriere',
  'https://www.hermesworld.com/de/karriere/',
  'https://www.gls-pakete.de/karriere',
  'https://www.dpd.com/de/de/ueber-dpd/karriere/',
  'https://www.jobs-ups.de/',
  'https://www.arvato.com/de-de/karriere.html',
  'https://www.ikea.com/de/de/this-is-ikea/work-with-us/',
  'https://www.decathlon-karriere.de/',
  'https://karriere.rewe.de/',
  'https://verbund.edeka/karriere/',
  'https://www.kaufland.de/karriere.html',
  'https://www.flaschenpost.de/karriere',
  'https://www.stellenwerk.de/berlin/',
  'https://www.englishjobs.de/jobs/berlin',
  'https://berlinstartupjobs.com/',
  'https://www.lieferando.de/en/career',
];

export const SEARCH_PRESETS: Array<{ label: string; criteria: SearchCriteria }> = [
  {
    label: 'Berlin Warehouse (Student / A2)',
    criteria: DEFAULT_CRITERIA,
  },
  {
    label: 'English Hospitality & Retail (Berlin)',
    criteria: {
      keywords: 'Barista, Kitchen Helper, Sales Associate, Store Staff, Minijob',
      location: 'Berlin',
      candidateProfile: 'University student, fluent English, German A1/A2',
      jobType: 'minijob',
    },
  },
  {
    label: 'Delivery & Rider Jobs (Berlin)',
    criteria: {
      keywords: 'Courier, Delivery Driver, Rider, Fahrradkurier, Paketbote',
      location: 'Berlin',
      candidateProfile: 'Student, English or German A2 level, flexible shifts',
      jobType: 'student_parttime',
    },
  },
];
