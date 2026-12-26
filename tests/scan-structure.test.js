// Page scannée : titre, intertitre et paragraphes restent séparés, quels que
// soient la fenêtre, la finesse de l'écran et l'avis du moteur de lecture.
const { chromium } = require("playwright");
const { serve, PDF } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, pass ? "" : info);
const EXPECTED = [1, 1, 3, 1, 3, 2];
// Lignes de base et corps réellement mesurés quand Tesseract a tout réuni.
const MERGED = [[197.6, 23.2], [261.9, 23.8], [298.2, 24.4], [335.1, 24.4], [394, 28], [438.7, 23.8], [475.6, 23.8], [511.9, 23.6], [567.9, 23.8], [606, 21.4]];
const EVEN = [130.5, 169.5, 209.5, 249, 288, 328, 367.5].map((y) => [y, 31.5]);
(async () => {
  const site = await serve(), browser = await chromium.launch();
  const open = async (width, deviceScaleFactor, extra = {}) => {
    const page = await (await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor, serviceWorkers: "block", ...extra })).newPage();
    await page.goto(site.url);
    await page.waitForTimeout(500);
    return page;
  };
  const plain = await open(900, 1);
  const cut = (lines) => plain.evaluate(async (all) => (await import("/src/ocr.js")).splitByLayout(all.map(([baseline, size]) => ({ baseline, size, words: [] }))).map((part) => part.length), lines);
  ok("un bloc réuni à tort est redécoupé", (await cut(MERGED)).join() === "1,3,1,3,2", (await cut(MERGED)).join());
  ok("un paragraphe régulier reste entier", (await cut(EVEN)).join() === "7", (await cut(EVEN)).join());
  ok("deux lignes seules restent ensemble", (await cut(EVEN.slice(0, 2))).join() === "2");
  // Un scan lu avant cette règle : rangé à la relecture, corrections gardées.
  const recalled = await plain.evaluate(async (all) => {
    const { recallScan, rememberScan } = await import("/src/memory.js");
    const lines = all.map(([baseline, size], i) => ({ baseline, size, words: [{ text: `corrigé${i}`, confidence: 100 }] }));
    rememberScan("essai", 1, "page", "en", [{ lines: [{ words: [{ text: "-" }] }] }, { lines }]);
    await new Promise((resolve) => setTimeout(resolve, 900));
    const found = await recallScan("essai", 1, "page", "en");
    return found.map((p) => `${p.lines.length}:${p.lines[0].words[0].text}`).join();
  }, MERGED);
  ok("un scan déjà en mémoire est redécoupé, mots corrigés compris", recalled === "1:corrigé0,3:corrigé1,1:corrigé4,3:corrigé5,2:corrigé8", recalled);
  await plain.context().close();
  const screens = [[390, 2, { hasTouch: true, isMobile: true }], [700, 1], [900, 1.5], [1280, 1.25], [1700, 1]];
  await Promise.all(screens.map(async ([width, scale, extra]) => {
    const page = await open(width, scale, extra);
    await page.setInputFiles("#file-input", `${PDF}/scan-structure.pdf`);
    await page.waitForSelector(".text-block, .ocr-offer", { timeout: 90000 });
    if (await page.locator(".ocr-offer").count()) await page.locator(".ocr-offer").click();
    await page.waitForSelector(".text-block", { timeout: 90000 });
    const found = await page.evaluate(async () => (await import("/src/state.js")).state.pageState.get(1).paragraphs.map((p) => [p.lines.length, p.text.slice(0, 20)]));
    ok(`même découpage : ${width} px, écran ×${scale}`, found.map(([n]) => n).join() === EXPECTED.join(), JSON.stringify(found));
    await page.context().close();
  }));
  await browser.close();
  site.close();
})().catch((e) => { console.log("ÉCHEC", e.message.slice(0, 400)); process.exit(1); });
