// La version : écrite à un seul endroit (sw.js), dite telle quelle par les
// rapports de panne, et différente à chaque publication.
const { chromium } = require("playwright");
const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs"), path = require("path");
const { serve } = require("./serveur");
const ROOT = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const git = (...args) => spawnSync("git", ["-C", ROOT, ...args], { encoding: "utf8" });
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, pass ? "" : info);
const versionOf = (text) => /CACHE_VERSION = "lectio-shell-(v[\w-]+)"/.exec(text)?.[1];
(async () => {
  const worker = read("sw.js"), version = versionOf(worker);
  ok("sw.js porte la version", Boolean(version));
  const elsewhere = ["index.html", ...fs.readdirSync(path.join(ROOT, "src")).filter((f) => f.endsWith(".js")).map((f) => `src/${f}`)].filter((f) => /lectio-shell-v\d|lectio-version/.test(read(f)));
  ok("la version n'est écrite nulle part ailleurs", !elsewhere.length, elsewhere.join());
  // La commande même de la mise en ligne : deux publications, deux versions.
  const sed = /sed -i -E "(s\/.+\/)" sw\.js/.exec(read(".github/workflows/mise-en-ligne.yml"))?.[1] || "";
  const published = ["aaaaaaa", "bbbbbbb"].map((sha) => versionOf(execFileSync("sed", ["-E", sed.replace("${GITHUB_SHA::7}", sha)], { input: worker, encoding: "utf8" })));
  ok("chaque publication change la version", published[0] === `${version}-aaaaaaa` && published[1] === `${version}-bbbbbbb`, published.join());
  // Oublier de la changer : le site diffère de celui en ligne, sous le même numéro.
  const online = git("show", "origin/main:sw.js");
  if (online.status === 0) {
    const changed = git("diff", "--quiet", "origin/main", "--", "index.html", "sw.js", "src", "vendor", "samples", "icons").status === 1;
    ok("un changement du site change le numéro", !changed || versionOf(online.stdout) !== version, `toujours ${version}`);
  }
  const site = await serve(), browser = await chromium.launch();
  for (const serviceWorkers of ["allow", "block"]) {
    const context = await browser.newContext({ serviceWorkers });
    let sent = null;
    await context.route("**/api/report", (route) => { sent = route.request().postDataJSON(); return route.fulfill({ status: 204 }); });
    const page = await context.newPage();
    await page.goto(site.url);
    if (serviceWorkers === "allow") await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 30000 });
    await page.evaluate(async () => (await import("/src/device.js")).sendCrashReport());
    ok(`le rapport dit la vraie version (${serviceWorkers === "allow" ? "installé" : "sans service worker"})`, sent?.version === version, JSON.stringify(sent));
    await context.close();
  }
  await browser.close();
  site.close();
})().catch((e) => { console.log("ÉCHEC", e.message); process.exit(1); });
