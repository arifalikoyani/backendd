# PDF Generator Express Backend

A high-performance Node.js & Express PDF generation backend using Puppeteer and Sparticuz Chromium, configured for Vercel Serverless deployment.

## Endpoints

### URL to PDF
- **Endpoint:** `POST /api/urltopdf`
- **Body:**
```json
{
  "url": "https://example.com"
}
```

## Running Locally

```bash
npm install
npm start
```

Runs at `http://localhost:5000`.

