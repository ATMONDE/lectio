// Carnet : un passage partagé en image. Liseuse : liens à la fin du paragraphe.
const { chromium } = require("playwright");
const { serve, PDF, IMAGES } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, pass ? "" : info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1200, height: 900 }, acceptDownloads: true })).newPage();
  page.on("pageerror", (e) => {
    console.error("ÉCHEC", e.message);
    process.exit(1);
  });
  await page.goto(site.url);
  await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
  await page.setInputFiles("#file-input", `${PDF}/liens.pdf`);
  await page.waitForSelector(".text-block");
  await page.evaluate(async () => {
    const { state } = await import("/src/state.js");
    const add = (await import("/src/db.js")).addHighlight;
    const base = { documentId: state.currentDocumentId, sourceLang: "en", targetLang: "fr", page: 1, createdAt: Date.now() };
    await add({ ...base, id: "a", sourceText: "Reading maketh a full man; conference a ready man; and writing an exact man.", translatedText: "La lecture rend l'homme complet, la conversation le rend alerte, et l'écriture le rend précis." });
  });
  await page.click("#highlights-btn");
  const [file] = await Promise.all([page.waitForEvent("download"), page.click('[data-action="share"]')]);
  await file.saveAs(`${IMAGES}/carte.png`);
  ok("image enregistrée, nommée d'après le passage", /^La lecture rend l'homme complet/.test(file.suggestedFilename()) && file.suggestedFilename().endsWith(".png"), file.suggestedFilename());
  const long = await page.evaluate(async () => {
    const { drawCard } = await import("/src/share-card.js");
    const text = "Une phrase assez longue pour remplir la carte entière, encore et encore. ".repeat(14);
    const canvas = await drawCard({ source: text, translation: text, title: "Un titre de document vraiment très long qui ne tient pas sur la ligne", page: 128 });
    const data = canvas.getContext("2d").getImageData(0, 0, 1080, 1080).data;
    // Rien d'écrit dans les marges.
    let stray = 0;
    for (let y = 0; y < 1080; y += 1) for (const x of [40, 1040]) if (data[(y * 1080 + x) * 4] !== 11) stray += 1;
    return { stray, url: canvas.toDataURL() };
  });
  ok("long passage : reste dans la carte", long.stray === 0, String(long.stray));
  require("fs").writeFileSync(`${IMAGES}/carte-longue.png`, Buffer.from(long.url.split(",")[1], "base64"));
  await page.keyboard.press("Escape");

  await page.evaluate(async () => (await import("/src/liseuse.js")).openLiseuse());
  await page.waitForSelector(".lis-link");
  await page.waitForTimeout(1200);
  const alone = await page.evaluate(() => [...document.querySelectorAll(".lis-figure")].filter((el) => /^\d$/.test(el._block.words.map((w) => w.text).join(""))).length);
  ok("liseuse : numéro de page pas répété à côté du bouton", alone === 0, String(alone));
  const labels = await page.locator(".lis-link").allInnerTexts();
  ok("liseuse : pages et sites liés", labels.some((t) => /^Page \d/.test(t.trim())) && labels.some((t) => /\w\.\w/.test(t)), labels.join(" | "));
  await page.screenshot({ path: `${IMAGES}/liseuse-liens.png` });
  await page.setViewportSize({ width: 700, height: 360 }); // assez bas pour devoir défiler
  const jump = page.locator(".lis-link", { hasText: "Page" }).first();
  const wanted = Number((await jump.innerText()).replace(/\D/g, ""));
  await jump.click();
  await page.waitForFunction((n) => parseInt(document.getElementById("liseuse-page").textContent, 10) === n, wanted, { timeout: 8000 });
  ok("liseuse : le lien mène à la page", true);
  await page.locator(".toast button", { hasText: "Retour" }).click();
  await page.waitForFunction(() => parseInt(document.getElementById("liseuse-page").textContent, 10) === 1, null, { timeout: 8000 });
  ok("liseuse : retour au point de départ", true);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.setInputFiles("#file-input", `${PDF}/livre.pdf`);
  // (une condition asynchrone compte toujours pour vraie dans waitForFunction)
  const until = async (test, wanted) => {
    for (let i = 0; i < 80; i += 1) {
      if ((await page.evaluate(test)) === wanted) return true;
      await page.waitForTimeout(100);
    }
    return false;
  };
  await until(async () => (await import("/src/state.js")).state.pdfDoc?.numPages, 4);
  await page.waitForSelector(".text-block");
  await page.click("#search-btn");
  await page.waitForSelector(".outline-item");
  const shape = await page.evaluate(async () => {
    const { outlineOf } = await import("/src/outline.js");
    const { state } = await import("/src/state.js");
    const walk = (items) => items.map((i) => [i.title, i.page, walk(i.items)]);
    return JSON.stringify(walk(await outlineOf(state.pdfDoc)));
  });
  const wantedShape = JSON.stringify([
    ["Chapter 1: The long road to the northern sea", 1, [["The harbour", 1, []], ["The ship", 2, []]]],
    ["Chapter 2: Winter", 3, [["The storm", 3, []], ["The island", 4, []]]],
  ]);
  ok("sommaire déduit des titres, sans l'en-tête répété", shape === wantedShape, shape);
  await page.screenshot({ path: `${IMAGES}/sommaire.png` });
  // Cours en diapositives : le même titre sur plusieurs pages de suite est une partie.
  const slides = await page.evaluate(async () => {
    const { headingsOf } = await import("/src/outline.js");
    const line = (text, size, y, page) => ({ text, size, y, page, right: 500 });
    const titles = ["Waves", "Waves", "Waves", "Quality factor", "Quality factor", "Tests"];
    const pages = titles.map((title, i) => [line(title, i > 3 ? 41 : 48, 700, i + 1), line("Some longer body text for this slide", 28, 600, i + 1), line("More body text on the slide", 28, 560, i + 1)]);
    return JSON.stringify(headingsOf(pages, { slides: true }).map((t) => [t.title, t.page]));
  });
  ok("diapositives : une entrée par partie", slides === '[["Waves",1],["Quality factor",4],["Tests",6]]', slides);
  await page.locator(".outline-item", { hasText: "The island" }).click();
  ok("sommaire déduit : mène à la page", await until(async () => (await import("/src/state.js")).state.currentPage, 4));
  // Un tiroir resté ouvert ne garde pas le document d'avant.
  await page.waitForTimeout(500);
  await page.click("#search-btn");
  await page.waitForSelector(".outline-item");
  await page.setInputFiles("#file-input", `${PDF}/liens.pdf`);
  ok("autre document : le tiroir se ferme", await until(() => document.getElementById("side-panel").hidden, true));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
