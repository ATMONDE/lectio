// L'interface se comprend seule : boutons nommés, visibles, sans débordement,
// et rien ne vient couvrir la page.
const { chromium } = require("playwright");
const { serve, PDF, SAMPLE, DOCUMENTS } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
const TOOLS = "Traduire|Mode lecture|Chercher|Carnet|Télécharger";
const SIZES = [
  ["petit téléphone", 344, 700, true],
  ["téléphone", 393, 830, true],
  ["tablette", 820, 1100, true],
  ["petit ordinateur", 1180, 720, false],
  ["ordinateur", 1440, 900, false],
];
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  await Promise.all(
    SIZES.map(async ([tag, width, height, touch]) => {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: "block" });
      const page = await context.newPage();
      const texts = (selector) => page.locator(selector).evaluateAll((list) => list.filter((el) => el.checkVisibility()).map((el) => el.innerText.trim()));
      const overflow = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".tool, .topbar button, .dock button, .dock label, .home button, .home a")]
            .filter((el) => el.checkVisibility() && (el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1 || el.getBoundingClientRect().left < -1))
            .map((el) => el.id || el.textContent.trim())
        );
      await page.goto(site.url);
      await page.waitForTimeout(700);
      ok(`${tag} : l'accueil dit quoi faire`, (await texts("#home-title, #home-open-btn")).join("|") .replace(/\s+/g, " ") === "Lis dans leur langue. Comprends dans la tienne.|Ouvrir un document");
      const first = await overflow();

      for (const file of [SAMPLE, `${DOCUMENTS}/cours.pptx`, `${PDF}/chambers.pdf`]) {
        const before = await page.evaluate(() => document.getElementById("doc-title").textContent);
        await page.setInputFiles("#file-input", file);
        await page.waitForFunction((old) => document.getElementById("doc-title").textContent !== old && document.querySelector(".text-block"), before);
        await page.waitForTimeout(500);
        if (file.endsWith("pptx") && !touch) {
          const bottom = await page.evaluate(() => document.querySelector(".page-wrapper").getBoundingClientRect().bottom - document.getElementById("dock").getBoundingClientRect().top);
          ok(`${tag} : la diapositive entière est visible`, bottom <= 0, `${bottom}`);
        }
      }
      ok(`${tag} : les outils portent leur nom`, (await texts(".tools .tool-name")).join("|") === TOOLS, (await texts(".tools .tool-name")).join("|"));
      const reader = await overflow();
      ok(`${tag} : rien ne couvre la page`, await page.evaluate(() => document.getElementById("install-card").hidden && document.getElementById("side-panel").hidden));

      await page.click("#lang-btn");
      if (width <= 720) ok(`${tag} : mot, phrase… en toutes lettres`, (await texts("#lang-popover .modes label")).join("|") === "Mot|Phrase|Paragraphe|Sélection");
      await page.keyboard.press("Escape");
      await page.click("#settings-btn");
      await page.waitForTimeout(500);
      const unnamed = await page.evaluate(() => [...document.querySelectorAll("#side-panel-body .segmented label, #side-panel-body .settings-tile, .gloss-actions button")].filter((el) => !/\p{L}{3}/u.test(el.textContent)).length);
      ok(`${tag} : réglages et bulle, chaque choix a un nom`, unnamed === 0, `${unnamed}`);
      await page.click("#side-panel-close");
      await page.waitForTimeout(400);
      await page.click("#home-btn");
      await page.waitForSelector(".resume-open");
      await page.waitForTimeout(300);
      ok(`${tag} : reprendre, puis les autres`, (await texts(".resume-title")).join() === "chambers" && (await texts("#documents .library-item-title")).length === 2);
      const back = [...first, ...reader, ...(await overflow())];
      ok(`${tag} : rien ne déborde`, back.length === 0, back.join(", "));
      await page.click(".resume-open");
      await page.waitForSelector(".text-block");
      ok(`${tag} : « Continuer » rouvre le document`, (await page.locator("#doc-title").textContent()) === "chambers");
      await context.close();
    })
  );
  await browser.close();
  site.close();
})().catch((error) => {
  console.log("ÉCHEC", error.message.slice(0, 600));
  process.exit(1);
});
