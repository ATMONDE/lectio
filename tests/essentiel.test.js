// Les parcours de tous les jours, sur ordinateur et sur téléphone.
const { chromium, devices } = require("playwright");
const fs = require("fs");
const { serve, PDF, IMAGES } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const errors = [];
  const run = async (tag, options) => {
    const touch = Boolean(options.hasTouch);
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`${tag} ${e.message}`));
    page.on("console", (m) => /Content.Security|Refused to/i.test(m.text()) && errors.push(`${tag} CSP ${m.text().slice(0, 200)}`));
    const press = (selector) => (touch ? page.tap(selector) : page.click(selector));
    await page.goto(site.url);
    await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
    await page.setInputFiles("#file-input", `${PDF}/chambers.pdf`);
    await page.waitForSelector(".text-block");
    await page.waitForTimeout(600);
    ok(`${tag} : document ouvert`, (await page.locator(".text-block").count()) > 50);
    ok(`${tag} : rien ne dépasse de l'écran`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    // Bulle
    const word = page.locator(".text-block", { hasText: /^energy/ }).first();
    await (touch ? word.tap() : word.click());
    await page.waitForFunction(() => {
      const b = document.getElementById("translation-bubble");
      return !b.hidden && !b.classList.contains("is-loading") && /énergie/i.test(b.textContent);
    }, null, { timeout: 90000 });
    ok(`${tag} : mot traduit`, true);
    await page.locator("#bubble-highlight-btn").click();
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    ok(`${tag} : Échap ferme la bulle`, await page.locator("#translation-bubble").isHidden());

    // Tout traduire
    await page.keyboard.press("t");
    await page.waitForFunction(() => {
      const lines = [...document.querySelectorAll(".overlay-line")];
      return lines.length > 5 && !lines.some((l) => l.classList.contains("is-pending"));
    }, null, { timeout: 90000 });
    await page.waitForTimeout(800);
    const full = await page.evaluate(() => {
      const lines = [...document.querySelectorAll(".overlay-line > span")];
      const wide = lines.filter((s) => s.getBoundingClientRect().right > s.closest(".overlay-layer").getBoundingClientRect().right + 1);
      return { text: lines.map((s) => s.textContent).join(" "), wide: wide.length };
    });
    ok(`${tag} : page traduite`, /facteur de qualité/i.test(full.text) && !full.wide, `${full.wide} lignes débordent`);
    await page.screenshot({ path: `${IMAGES}/essentiel-${tag}.png` });
    await page.keyboard.press("t");

    // Export
    await press("#export-btn");
    await page.waitForSelector("#export-dialog[open]");
    // Sur ordinateur, le fichier s'enregistre seul ; sur téléphone, une fenêtre propose quoi en faire.
    const saved = page.waitForEvent("download", { timeout: 180000 });
    await press("#export-go");
    if (touch) {
      await page.waitForSelector("#export-ready-dialog[open]", { timeout: 180000 });
      await page.tap("#export-save");
    }
    const download = await saved;
    const file = `${IMAGES}/export-${tag}.pdf`;
    await download.saveAs(file);
    ok(`${tag} : PDF traduit téléchargé`, fs.readFileSync(file).subarray(0, 5).toString() === "%PDF-" && fs.statSync(file).size > 20000, `${fs.statSync(file).size} octets`);

    // Rechargement hors connexion : document, carnet et traducteur sont là
    await page.waitForFunction(() => navigator.serviceWorker.controller || navigator.serviceWorker.ready.then((r) => r.active), null, { timeout: 30000 });
    await page.reload();
    await page.waitForTimeout(3000);
    await context.setOffline(true);
    await page.reload();
    await page.waitForTimeout(1500);
    const kept = await page.evaluate(async () => {
      const db = await import("/src/db.js");
      return [(await db.listDocuments()).length, (await db.listAllHighlights()).map((h) => h.sourceText).join()];
    });
    ok(`${tag} : hors connexion, document et carnet gardés`, kept[0] === 1 && /energy/i.test(kept[1]), JSON.stringify(kept));
    await context.close();
  };
  await Promise.all([run("ordinateur", { viewport: { width: 1300, height: 900 } }), run("téléphone", devices["Pixel 7"])]);
  ok("aucune erreur ni blocage de sécurité", !errors.length, errors.join(" ; "));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
