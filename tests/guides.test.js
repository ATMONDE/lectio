// Les pages de présentation : titres, liens, écrans, et service worker.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const { serve } = require("./serveur");
const ROOT = path.join(__dirname, "..");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, pass ? "" : info);
const SLUGS = ["traduire-un-pdf-en-francais", "lire-un-pdf-scanne"];
(async () => {
  const css = fs.readFileSync(path.join(ROOT, "guides/guide.css"), "utf8");
  ok("aucune couleur hors des jetons", !/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i.test(css));
  const map = fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8");
  const site = await serve(), browser = await chromium.launch();
  const titles = new Set();
  for (const slug of SLUGS) {
    ok(`${slug} : dans la liste des pages`, map.includes(`/${slug}/</loc>`));
    for (const [width, height] of [[320, 640], [390, 844], [1280, 800]]) {
      const page = await (await browser.newContext({ viewport: { width, height }, serviceWorkers: "block" })).newPage();
      const errors = [];
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("response", (r) => r.status() >= 400 && errors.push(r.url()));
      await page.goto(`${site.url}${slug}/`);
      const seen = await page.evaluate(() => ({ title: document.title, h1: document.querySelectorAll("h1").length, wide: document.documentElement.scrollWidth > innerWidth, canonical: document.querySelector("link[rel=canonical]").href, broken: [...document.images].filter((i) => !i.naturalWidth || !i.hasAttribute("alt")).length, links: [...document.querySelectorAll('a[href^="/"]')].map((a) => a.href) }));
      ok(`${slug} ${width} : tient à l'écran, sans erreur`, !seen.wide && !errors.length && !seen.broken && seen.h1 === 1, JSON.stringify([seen, errors]));
      if (width === 1280) {
        titles.add(seen.title);
        ok(`${slug} : titre court, adresse officielle`, seen.title.length <= 65 && seen.canonical.endsWith(`/${slug}/`), seen.title);
        const states = await Promise.all([...new Set(seen.links)].map(async (link) => (await page.request.get(link)).status()));
        ok(`${slug} : chaque lien mène quelque part`, states.every((s) => s === 200), states.join());
      }
      await page.context().close();
    }
  }
  ok("un titre différent par page", titles.size === SLUGS.length);
  // Quelqu'un qui a déjà Lectio : son service worker ne doit pas ouvrir l'accueil à la place.
  const page = await (await browser.newContext()).newPage();
  await page.goto(site.url);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true })); });
  const linked = await page.evaluate(() => [...document.querySelectorAll(".home-foot a")].map((x) => x.getAttribute("href")));
  ok("l'accueil mène à chaque page", SLUGS.every((slug) => linked.includes(`/${slug}/`)), linked.join());
  await page.goto(`${site.url}${SLUGS[0]}/`);
  ok("la page s'ouvre aussi avec Lectio installé", (await page.locator("h1").innerText()) === "Traduire un PDF en français");
  await page.locator(".guide-open").first().click();
  await page.waitForSelector("#home-open-btn");
  ok("le bouton ouvre l'application", true);
  await browser.close();
  site.close();
})().catch((e) => { console.log("ÉCHEC", e.message); process.exit(1); });
