# ScoutSheet — Job Search & Multi-Site Sheet Builder

ScoutSheet lets you search Google and scan 100–200+ company career websites for targeted jobs (including student-friendly Berlin warehouse roles and German/Berlin game dev & tech engineering roles), inspect every match in an interactive table, and download the results as a formatted Excel (`.xlsx`) or CSV (`.csv`) spreadsheet.

## Included Site Directories

- `public/assets/aistudio/gemini-code-1796757643908_5cb61614.md`: **100 Direct Job Application Portals & Logistics Employers (Berlin & Germany)** for students with English or German A2 proficiency.
- `public/assets/aistudio/gemini-code-1796757637483_36be8d71.md`: **200 Game Development Studios & Tech Companies (Berlin & Germany)** including Berlin/German game studios, gaming job boards, and tech engineering hubs.

Both directories and matching search presets are built directly into the **Search Profile** and **Scan Websites** packs in the UI.

## Features

- **Google Search Job Discovery**: Uses server-side Gemini Google Search grounding to find active job postings matching your keywords, location, and language/student profile.
- **Multi-Website Batch Scanner (100–200+ URLs)**: Load the built-in 100 Warehouse or 200 Game Dev + Tech packs, or paste/import any `.txt`, `.csv`, or `.md` URL directory. Automatically discovers `/careers` or `/karriere` subpages, extracts `mailto:` emails, `JobPosting` JSON-LD, and application links, with optional Google site-index fallback for blocked or JavaScript-rendered pages.
- **One-Click Sheet Export (`.xlsx` & `.csv`)**: Exports `Company Name`, `Website`, `Job Name`, `Apply Email`, `Apply Link`, `Where to Apply (Email / Link)`, `Location`, `Language & Student Fit`, and `Job Details`.

## Quick Start

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure environment variables**
   ```bash
   cp .env.example .env
   ```
   Set `GEMINI_API_KEY` inside `.env`.

3. **Run in development**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

4. **Build and run for production**
   ```bash
   npm run build
   npm start
   ```
