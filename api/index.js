const express = require("express");
const cors = require("cors");
const urlToPdfHandler = require("./urltopdf");
const { mountUpload } = require("./upload");
const { mountCleanup } = require("./cleanup");

const app = express();

app.use(cors({ origin: "*", exposedHeaders: ["Content-Disposition"] }));
app.use(express.json({ limit: "20mb" }));

// Health endpoints
app.get("/", (req, res) => res.json({ status: "ok", message: "PDF Generator API is running!" }));
app.get("/api/health", (req, res) => res.json({ status: "ok" }));

// Route handlers for local Express server
app.post("/", urlToPdfHandler);
app.all("/api/urltopdf", urlToPdfHandler);
app.all("/urltopdf", urlToPdfHandler);

// Upload PDF to R2
mountUpload(app);

// Cleanup expired PDFs in R2 (khanpdfs/)
mountCleanup(app);

const PORT = process.env.PORT || 5000;
if (process.env.NODE_ENV !== "production") {
  app.listen(PORT, () => console.log(`Backend server running on http://localhost:${PORT}`));
}

module.exports = app;
