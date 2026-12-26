// Sert le site en local avec les en-têtes de vercel.json. Les modèles de
// traduction sont téléchargés une fois, puis gardés hors du dépôt.
const http = require("http"), fs = require("fs"), os = require("os"), path = require("path");
const { execFileSync } = require("child_process");
const ROOT = path.join(__dirname, "..");
const TMP = path.join(os.tmpdir(), "lectio-tests");
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json")));
const HEADERS = Object.fromEntries(vercel.headers[0].headers.map((h) => [h.key, h.value.replace(/; upgrade-insecure-requests/, "")]));
const MODELS = vercel.rewrites.find((r) => r.source.startsWith("/models/")).destination.replace(":path*", "");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".pdf": "application/pdf", ".webmanifest": "application/manifest+json" };

function model(name) {
  const file = path.join(TMP, "models", name);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const part = `${file}.${process.pid}`;
    execFileSync("curl", ["-sSf", "--retry", "3", "--compressed", "-o", part, MODELS + name]);
    fs.renameSync(part, file);
  }
  return file;
}
function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let url = decodeURIComponent(req.url.split("?")[0]);
      if (url.endsWith("/")) url += "index.html";
      const file = path.join(ROOT, path.normalize(url));
      try {
        const body = fs.readFileSync(url.startsWith("/models/") ? model(url.slice(8)) : file);
        res.writeHead(200, { ...HEADERS, "content-type": MIME[path.extname(url)] || "application/octet-stream" });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end();
      }
    });
    server.listen(0, () => resolve({ url: `http://localhost:${server.address().port}/`, close: () => server.close() }));
  });
}
module.exports = { serve, PDF: path.join(TMP, "pdf"), IMAGES: path.join(TMP, "images"), DOCUMENTS: path.join(TMP, "documents"), SAMPLE: path.join(ROOT, "samples", "exemple-of-studies.pdf") };
