const { chromium, devices } = require("playwright");
const { serve, PDF, IMAGES } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const errors = [];
  const open = async (file, options = {}) => {
    const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1200, height: 900 }, ...options })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(site.url);
    await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
    await page.setInputFiles("#file-input", `${PDF}/${file}`);
    await page.waitForSelector(".text-block");
    await page.waitForTimeout(500);
    return page;
  };
  const warm = (page) => page.evaluate(async () => (await import("/src/translate.js")).loadEngine("en", "fr"));
  const status = (page) => page.locator(".search-status").first().textContent();
  const find = async (page, query, pattern) => {
    if (!(await page.locator("#doc-search-input").isVisible().catch(() => false))) await page.keyboard.press("Control+f");
    await page.fill("#doc-search-input", query);
    await page.waitForFunction((re) => new RegExp(re).test(document.querySelector(".search-status").textContent), pattern, { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(1500);
    return { status: await status(page), marks: await page.locator("#side-panel .search-hit mark").allTextContents() };
  };

  // Traducteur absent : rien ne se télécharge sans un geste.
  let page = await open("tab.pdf");
  const asked = [];
  page.on("request", (r) => r.url().includes("/models/") && asked.push(r.url()));
  let r = await find(page, "cuivre", "Aucun");
  const button = page.locator(".search-meaning");
  ok("traducteur absent : un bouton, aucun téléchargement", (await button.count()) === 1 && !asked.length, r.status);
  await button.click();
  await page.waitForSelector("#side-panel .search-hit", { timeout: 60000 });
  await page.waitForTimeout(2000);
  ok("cuivre → copper", /^cuivre → copper · 5 résultats$/.test(await status(page)), await status(page));

  r = await find(page, "Facteur de qualité", "→ quality");
  ok("groupe de mots", r.marks.length === 5 && r.marks.every((m) => /^quality factor$/i.test(m)), JSON.stringify(r));
  r = await find(page, "échantillons", "→ sample");
  ok("pluriel et accent", r.marks.length >= 4 && r.marks.every((m) => /^samples?$/i.test(m)), JSON.stringify(r));
  r = await find(page, "copper", "^5 résultats");
  ok("mot du document : recherche directe", /^5 résultats/.test(r.status), r.status);
  r = await find(page, "girafe", "Aucun");
  await page.waitForTimeout(1500);
  ok("mot absent", /^Aucun résultat/.test(await status(page)) && !r.marks.length, await status(page));
  await find(page, "cuivre", "→ copper");
  await page.locator("#side-panel .search-hit").nth(1).click();
  await page.waitForSelector(".is-found");
  await page.waitForTimeout(500);
  ok("le résultat est montré, avec la barre", /copper/i.test(await page.locator(".is-found").first().textContent()) && (await page.locator("body > .hit-nav-count, body > .hit-nav .hit-nav-count").textContent()) === "2 / 5");

  // Terme du glossaire
  await page.evaluate(async () => (await import("/src/glossary.js")).setTerm("en", "fr", "stainless steel", "l'inox"));
  r = await find(page, "inox", "→ stainless");
  ok("terme du glossaire", r.marks.length === 2 && r.marks.every((m) => /^stainless steel$/i.test(m)), JSON.stringify(r));
  await page.context().close();

  // Liseuse, sur téléphone
  page = await open("tab.pdf", devices["Pixel 7"]);
  await page.evaluate(async () => (await import("/src/liseuse.js")).openLiseuse());
  await page.waitForFunction(() => document.querySelector(".lis-figure")?._block.translatedUrl, null, { timeout: 60000 });
  await page.tap("#liseuse-toc");
  await page.fill("#liseuse-search", "inoxydable acier lourd");
  await page.waitForTimeout(4000);
  const text = await page.locator("#liseuse-search-status").textContent();
  await page.fill("#liseuse-search", "lourd inoxydable");
  await page.waitForTimeout(400);
  await page.waitForFunction(() => document.querySelector("#liseuse-hits .search-hit"), null, { timeout: 60000 });
  await page.locator("#liseuse-hits .search-hit").first().tap();
  await page.waitForTimeout(900);
  ok("liseuse", await page.evaluate(() => /stainless.*heaviest/i.test(String([...(CSS.highlights.get("lis-found") || [])][0]))), text);
  await page.context().close();

  // Vitesse sur un long vocabulaire, puis relecture immédiate
  page = await open("chambers.pdf");
  await warm(page);
  let t = Date.now();
  r = await find(page, "champ électrique", "→ electric");
  const first = Date.now() - t;
  ok("cours technique", r.marks.length === 8 && r.marks.every((m) => /^electric field$/i.test(m)), `${first} ms ${JSON.stringify(r)}`);
  await page.screenshot({ path: `${IMAGES}/sens.png` });

  // Synonymes : l'autre sens, téléchargé seulement après un geste
  const back = [];
  page.on("request", (r) => r.url().includes("/models/fren/") && back.push(r.url()));
  r = await find(page, "enceinte", "Aucun");
  const more = page.locator(".search-meaning");
  await more.waitFor();
  const label = await more.textContent();
  ok("synonyme : proposé, rien de téléchargé", /synonymes · \d+ Mo/.test(label) && !back.length, label);
  await page.screenshot({ path: `${IMAGES}/synonymes.png` });
  await more.click();
  await page.waitForSelector("#side-panel .search-hit", { timeout: 60000 });
  ok("enceinte → enclosure", /^enceinte → enclosure · 4 résultats$/.test(await status(page)), await status(page));
  await find(page, "bruit", "Aucun");
  r = await find(page, "brasseur de modes", "→ mode");
  ok("groupe de mots synonyme", r.marks.length === 12 && r.marks.every((m) => /^mode stirrer$/i.test(m)), JSON.stringify(r));
  r = await find(page, "girafe", "Aucun");
  ok("mot vraiment absent : aucun bouton", /^Aucun/.test(await status(page)) && !(await more.count()), await status(page));
  ok("aucune erreur", !errors.length, errors.join(" ; "));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 400));
  process.exit(1);
});
