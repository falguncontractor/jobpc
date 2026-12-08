# ScoutSheet — Job Search & Multi-Site Sheet Builder

ScoutSheet lets you search Google and scan 100+ company career websites for targeted jobs (for example, student-friendly English or German A2 warehouse roles in Berlin), inspect every match in an interactive table, and download the results as a formatted Excel (`.xlsx`) or CSV (`.csv`) spreadsheet.

## Features

- **Google Search Job Discovery**: Uses server-side Gemini Google Search grounding to find active job postings matching your keywords, location, and language/student profile.
- **100+ Website Batch Scanner**: Paste or import a `.txt` / `.csv` list of up to 100+ company websites or career pages. Automatically discovers `/careers` or `/karriere` subpages, extracts `mailto:` emails, `JobPosting` JSON-LD, and application links, with optional Google site-index fallback for blocked or JavaScript-rendered pages.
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
