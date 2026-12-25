const { getBrowser } = require("../lib/browser");
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const path = require("path");
const crypto = require("crypto");

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const s3 = new S3Client({
  region: "auto",
  endpoint: process.env.R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

const VALID_MARGINS = new Set(["0mm", "5mm", "10mm", "15mm", "20mm", "1cm", "0.5in"]);
const VALID_FORMATS = new Set([
  "A4", "Letter", "Legal", "Tabloid", "Ledger",
  "A0", "A1", "A2", "A3", "A5", "A6",
]);
const CUSTOM_SIZE_RE = /^(\d+(?:\.\d+)?)(mm|cm|in|px)\s+(\d+(?:\.\d+)?)(mm|cm|in|px)$/;

function parseMargins(input) {
  if (!input || typeof input !== "string") return null;
  const parts = input.trim().split(/\s+/);
  let top, right, bottom, left;

  if (parts.length === 1) {
    top = right = bottom = left = parts[0];
  } else if (parts.length === 2) {
    top = bottom = parts[0];
    right = left = parts[1];
  } else if (parts.length === 3) {
    top = parts[0];
    right = left = parts[1];
    bottom = parts[2];
  } else if (parts.length === 4) {
    [top, right, bottom, left] = parts;
  } else {
    return { error: true };
  }

  for (const v of [top, right, bottom, left]) {
    if (!VALID_MARGINS.has(v)) return { error: true };
  }
  return { top, right, bottom, left };
}

function parsePaperSize(input) {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  for (const fmt of VALID_FORMATS) {
    if (trimmed.toLowerCase() === fmt.toLowerCase()) return { format: fmt };
  }
  const match = trimmed.match(CUSTOM_SIZE_RE);
  if (match) return { width: match[1] + match[2], height: match[3] + match[4] };
  return { error: true };
}

function countPdfPages(buffer) {
  const text = buffer.toString("latin1");
  const matches = text.match(/\/Type\s*\/Page(?!s)/g);
  return matches ? matches.length : 1;
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") {
    return res.status(405).json({ error: true, status: 405, message: "Method not allowed. Use POST." });
  }

  const startTime = Date.now();
  let browser;
  let page;

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const {
      url,
      name,
      margins,
      paperSize = "A4",
      orientation = "Portrait",
      header,
      footer,
    } = body;

    // --- Validate URL ---
    if (!url || typeof url !== "string") {
      return res.status(400).json({ error: true, status: 400, message: "A valid 'url' is required." });
    }
    try {
      const parsed = new URL(url);
      if (!["http:", "https:"].includes(parsed.protocol)) {
        return res.status(400).json({ error: true, status: 400, message: "URL must start with http:// or https://" });
      }
    } catch {
      return res.status(400).json({ error: true, status: 400, message: "Invalid URL format." });
    }

    // --- Validate orientation ---
    const orientLower = (orientation || "portrait").toLowerCase();
    if (orientLower !== "portrait" && orientLower !== "landscape") {
      return res.status(400).json({ error: true, status: 400, message: "Invalid orientation. Use 'Portrait' or 'Landscape'." });
    }

    // --- Validate margins ---
    const margin = parseMargins(margins);
    if (margins && (!margin || margin.error)) {
      return res.status(400).json({
        error: true, status: 400,
        message: "Invalid margins. Format: 'top right bottom left'. Allowed: 0mm, 5mm, 10mm, 15mm, 20mm, 1cm, 0.5in",
      });
    }

    // --- Validate paper size ---
    const size = parsePaperSize(paperSize);
    if (!size || size.error) {
      return res.status(400).json({
        error: true, status: 400,
        message: "Invalid paperSize. Use: A4, Letter, Legal, Tabloid, Ledger, A0-A6, or custom like '200mm 300mm'.",
      });
    }

    // --- Build PDF options ---
    const pdfOptions = {
      landscape: orientLower === "landscape",
      printBackground: true,
      margin: margin || { top: "10mm", right: "0mm", bottom: "0mm", left: "0mm" },
    };

    if (size.format) {
      pdfOptions.format = size.format;
    } else {
      pdfOptions.width = size.width;
      pdfOptions.height = size.height;
    }

    if (header || footer) {
      pdfOptions.displayHeaderFooter = true;
      pdfOptions.headerTemplate = header || "<span></span>";
      pdfOptions.footerTemplate = footer || "<span></span>";
    }

    // --- Generate PDF ---
    browser = await getBrowser();
    page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(url, { waitUntil: "networkidle2", timeout: 30000 });

    const pdfBuffer = Buffer.from(await page.pdf(pdfOptions));

    // --- Count pages ---
    const pageCount = countPdfPages(pdfBuffer);

    // --- Determine filename ---
    let filename = "page.pdf";
    if (name && typeof name === "string") {
      filename = name.endsWith(".pdf") ? name : `${name}.pdf`;
    } else {
      try {
        const host = new URL(url).hostname.replace(/[^a-zA-Z0-9.-]/g, "_");
        filename = `${host}.pdf`;
      } catch {}
    }

    // --- Upload to R2 ---
    const key = `pdfs/${crypto.randomUUID()}-${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}`;

    await s3.send(new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
      Body: pdfBuffer,
      ContentType: "application/pdf",
    }));

    const publicUrl = `${process.env.R2_PUBLIC_URL}/${key}`;
    const duration = Date.now() - startTime;

    return res.status(200).json({
      url: publicUrl,
      pageCount,
      error: false,
      status: 200,
      name: filename,
      credits: pageCount * 5,
      duration,
      outputLinkValidTill: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    });
  } catch (error) {
    console.error("URL to PDF error:", error);
    const duration = Date.now() - startTime;
    const msg = error instanceof Error ? error.message : "Failed to generate PDF from URL";
    return res.status(500).json({ error: true, status: 500, message: msg, duration });
  } finally {
    if (page) try { await page.close(); } catch {}
    if (browser) try { await browser.close(); } catch {}
  }
};
