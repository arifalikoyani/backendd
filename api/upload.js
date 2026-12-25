const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const multer = require("multer");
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

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype !== "application/pdf") {
      return cb(new Error("Only PDF files are allowed."));
    }
    cb(null, true);
  },
});

function sanitizeFilename(name) {
  if (!name || typeof name !== "string") return null;
  let clean = name.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!clean.toLowerCase().endsWith(".pdf")) clean += ".pdf";
  return clean;
}

async function handleUpload(req, res) {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No file provided. Send a PDF as multipart field 'file'.",
      });
    }

    const folder = req.body.folder ? req.body.folder.replace(/[^a-zA-Z0-9_-]/g, "") : "";
    const filename = sanitizeFilename(req.body.name) || sanitizeFilename(req.file.originalname) || `${crypto.randomUUID()}.pdf`;
    const key = folder ? `${folder}/${filename}` : filename;

    await s3.send(new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
      Body: req.file.buffer,
      ContentType: "application/pdf",
    }));

    const publicUrl = `${process.env.R2_PUBLIC_URL}/${key}`;

    return res.status(200).json({
      success: true,
      data: { url: publicUrl, key, name: filename, size: req.file.size },
    });
  } catch (error) {
    console.error("Upload error:", error);
    const msg = error instanceof Error ? error.message : "Upload failed";
    return res.status(500).json({ success: false, message: msg });
  }
}

// Vercel serverless handler
module.exports = (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method not allowed. Use POST." });
  }

  upload.single("file")(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
    handleUpload(req, res);
  });
};

// For local Express mounting
module.exports.mountUpload = function (app) {
  app.post("/api/upload", module.exports);
};
