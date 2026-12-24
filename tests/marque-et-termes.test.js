// La marque survit au zoom ; les lignes répétées ne font pas des termes clés.
const { chromium } = require("playwright");
const { serve, PDF } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1200, height: 900 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(site.url);
  await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
  await page.setInputFiles("#file-input", `${PDF}/tab.pdf`);
  await page.waitForSelector(".text-block");
  await page.waitForTimeout(500);
  await page.keyboard.press("Control+f");
  await page.fill("#doc-search-input", "quality factor");
  await page.waitForTimeout(600);
  await page.locator("#side-panel .search-hit").nth(1).click();
  await page.waitForSelector(".is-found");
  await page.waitForTimeout(500);
  const place = () => page.evaluate(() => [...document.querySelectorAll(".is-found")].map((e) => [...e.parentElement.querySelectorAll(".text-block")].indexOf(e)).join());
  const before = await place();
  const width = () => page.evaluate(() => document.querySelector(".is-found")?.getBoundingClientRect().width || 0);
  const small = await width();
  await page.click("#zoom-in-btn");
  await page.waitForTimeout(1500);
  ok("la marque survit au zoom, au même endroit", before && (await place()) === before && (await width()) > small * 1.05, `${before} / ${await place()}`);
  await page.keyboard.press("Escape");
  await page.click("#zoom-out-btn");
  await page.waitForTimeout(1500);
  ok("fermée, elle ne revient pas", (await place()) === "");

  const terms = await page.evaluate(async () => {
    const { extractTerms } = await import("/src/key-terms.js");
    const footer = "Dassault Systems confidential report 12";
    const pages = ["The skin depth of the wall is small.", "A large skin depth means high losses.", "We compute the skin depth again here.", "Losses grow when the skin depth is large.", "Another page about losses in metal."];
    const verse = "if he confer little he had need\nhave a present wit and little time";
    return {
      footer: extractTerms(pages.map((p, i) => `${p}\n${footer.replace("12", i)}`).join("\n"), "en").map((t) => t.term),
      verse: extractTerms(Array(5).fill(verse).join("\n"), "en").map((t) => t.term),
    };
  });
  ok("pied de page écarté, vrai terme gardé", terms.footer.includes("skin depth") && !terms.footer.some((t) => /dassault|confidential/i.test(t)), terms.footer.join(", "));
  ok("groupes de hasard écartés", !terms.verse.some((t) => t.includes(" ")), terms.verse.join(", "));
  ok("aucune erreur", !errors.length, errors.join(" ; "));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 400));
  process.exit(1);
});
