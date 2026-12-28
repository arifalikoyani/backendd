const { S3Client, ListObjectsV2Command, DeleteObjectsCommand } = require("@aws-sdk/client-s3");
const crypto = require("crypto");
const path = require("path");

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const FOLDER_PREFIX = "khanpdfs/";
const MAX_AGE_HOURS = 2;
const MAX_AGE_MS = MAX_AGE_HOURS * 60 * 60 * 1000;
const DELETE_BATCH_SIZE = 1000;
const TIMESTAMP_KEY_REGEX = /^khanpdfs\/(\d{13})-.+\.pdf$/i;

const s3 = new S3Client({
  region: "auto",
  endpoint: process.env.R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

function checkAuth(req) {
  const secret = process.env.CLEANUP_SECRET;
  if (!secret) {
    return { ok: false, status: 500, message: "CLEANUP_SECRET is not configured." };
  }

  const authHeader = req.headers.authorization || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const headerToken = typeof req.headers["x-cleanup-secret"] === "string"
    ? req.headers["x-cleanup-secret"].trim()
    : "";
  const provided = bearerToken || headerToken;

  const expectedBuf = Buffer.from(secret);
  const providedBuf = Buffer.from(provided);
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return { ok: false, status: 401, message: "Unauthorized." };
  }

  return { ok: true };
}

async function handleCleanup(req, res) {
  const auth = checkAuth(req);
  if (!auth.ok) {
    return res.status(auth.status).json({ success: false, message: auth.message });
  }

  const bucket = process.env.R2_BUCKET_NAME;
  if (!bucket) {
    return res.status(500).json({ success: false, message: "R2_BUCKET_NAME is not configured." });
  }

  try {
    const now = Date.now();
    let continuationToken;
    let checked = 0;
    let keptCount = 0;
    let skippedCount = 0;
    const toDelete = [];

    do {
      const listRes = await s3.send(new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: FOLDER_PREFIX,
        ContinuationToken: continuationToken,
      }));

      for (const obj of listRes.Contents || []) {
        const key = obj.Key;
        if (!key) continue;

        checked += 1;
        const match = TIMESTAMP_KEY_REGEX.exec(key);
        if (!match) {
          skippedCount += 1;
          continue;
        }

        const uploadTimestamp = Number(match[1]);
        if (!Number.isFinite(uploadTimestamp)) {
          skippedCount += 1;
          continue;
        }

        if (now - uploadTimestamp > MAX_AGE_MS) {
          toDelete.push(key);
        } else {
          keptCount += 1;
        }
      }

      continuationToken = listRes.IsTruncated ? listRes.NextContinuationToken : undefined;
    } while (continuationToken);

    const deletedKeys = [];
    const failedKeys = [];

    for (let i = 0; i < toDelete.length; i += DELETE_BATCH_SIZE) {
      const batch = toDelete.slice(i, i + DELETE_BATCH_SIZE);
      const deleteRes = await s3.send(new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: {
          Objects: batch.map((Key) => ({ Key })),
          Quiet: false,
        },
      }));

      for (const item of deleteRes.Deleted || []) {
        if (item.Key) deletedKeys.push(item.Key);
      }
      for (const err of deleteRes.Errors || []) {
        failedKeys.push({ key: err.Key, code: err.Code, message: err.Message });
      }
    }

    const data = {
      folder: FOLDER_PREFIX,
      maxAgeHours: MAX_AGE_HOURS,
      checkedAt: new Date(now).toISOString(),
      checked,
      deletedCount: deletedKeys.length,
      keptCount,
      skippedCount,
      deletedKeys,
    };

    if (failedKeys.length > 0) {
      return res.status(500).json({
        success: false,
        message: "Some expired PDFs failed to delete.",
        data: { ...data, failedKeys },
      });
    }

    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error("Cleanup error:", error);
    const msg = error instanceof Error ? error.message : "Cleanup failed";
    return res.status(500).json({ success: false, message: msg });
  }
}

// Vercel serverless handler
function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-cleanup-secret");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method not allowed. Use GET or POST." });
  }

  return handleCleanup(req, res);
}

module.exports = handler;

// For local Express mounting
module.exports.mountCleanup = function (app) {
  app.all("/api/cleanup", handler);
};
