#!/usr/bin/env node
// Tiny static server for the dApp (no build step).
//   npm run frontend   ->  http://localhost:5173  (dashboard)
//                          http://localhost:5173/verify.html?batch=1  (consumer QR page)
// Also serves ../deployment.json and the ethers.js browser bundle from node_modules.
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.PORT || 5173);
const ROOT = __dirname;
const ROUTES = {
  "/deployment.json": path.join(ROOT, "..", "deployment.json"),
  "/vendor/ethers.js": path.join(ROOT, "..", "node_modules", "ethers", "dist", "ethers.umd.min.js"),
};
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };

http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);
  // Only files inside frontend/ plus the two explicit routes (never .env etc.).
  const file = ROUTES[url] || path.join(ROOT, url === "/" ? "index.html" : url);
  const allowed = ROUTES[url] || file.startsWith(ROOT + path.sep);
  if (!allowed || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain" });
    return res.end(url === "/deployment.json" ? "deployment.json missing: run `npm run deploy:local`" : "not found");
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`PharmaTrace dApp on http://localhost:${PORT}  (consumer page: /verify.html?batch=1)`));
