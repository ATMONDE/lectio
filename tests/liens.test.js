// Liens d'un PDF : dans la page, dans la bulle, et dans l'export traduit.
const { chromium } = require("playwright");
const { execFileSync } = require("child_process");
const { serve, PDF } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const errors = [];
  const open = async (options) => {
    const page = await (await browser.newContext({ serviceWorkers: "block", ...options })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.opened = [];
      window.open = (url, target, features) => void window.opened.push([url, target, features].join(" "));
    });
    await page.goto(site.url);
    await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
    await page.setInputFiles("#file-input", `${PDF}/liens.pdf`);
    await page.waitForSelector(".text-block[data-link]");
    await page.waitForTimeout(500);
    return page;
  };
  const word = (page, text) => page.locator(".text-block", { hasText: text }).first();
  const current = (page) => page.evaluate(async () => (await import("/src/state.js")).state.currentPage);

  let page = await open({ viewport: { width: 1200, height: 900 } });
  await word(page, /^cycle/).click();
  await page.waitForTimeout(600);
  ok("souris : un clic suit le renvoi", (await current(page)) === 2);
  await page.locator(".toast button", { hasText: "Retour" }).click();
  await page.waitForTimeout(700);
  ok("retour à la page quittée", (await current(page)) === 1);
  await page.waitForSelector(".text-block[data-link]");
  await word(page, /^documentation/).click();
  await word(page, /example\.com/).click();
  await page.locator(".page-link").click();
  const opened = await page.evaluate(() => window.opened);
  ok("adresses ouvertes à part, sans référent", opened.length === 3 && /^https:\/\/example\.org\/doc%20one\?a=\(1\) _blank noopener,noreferrer$/.test(opened[0]) && /^https:\/\/www\.example\.com\/help /.test(opened[1]) && /^mailto:/.test(opened[2]), JSON.stringify(opened));
  ok("mot ordinaire : pas de lien", !(await word(page, /^before/).getAttribute("data-link")));

  await page.click("#export-btn");
  await page.waitForSelector("#export-dialog[open]");
  const download = page.waitForEvent("download", { timeout: 90000 });
  await page.click("#export-go");
  await (await download).saveAs("/tmp/lectio-tests/liens-export.pdf");
  const read = JSON.parse(
    execFileSync("python3", ["-c", `
import json
from pypdf import PdfReader
r = PdfReader("/tmp/lectio-tests/liens-export.pdf", strict=True)
def walk(o): return [walk(x) if isinstance(x, list) else [x.title, r.get_destination_page_number(x)] for x in o]
links = [a.get_object() for a in r.pages[0].get("/Annots", [])]
print(json.dumps({"outline": walk(r.outline), "uris": [a["/A"]["/URI"] for a in links if "/A" in a], "dests": [r.get_page_number(a["/Dest"][0].get_object()) for a in links if "/Dest" in a]}))
`]).toString()
  );
  ok("export : sommaire traduit", read.outline.length === 3 && /cycle de l'eau/i.test(read.outline[0][0]) && read.outline[0][1] === 1 && Array.isArray(read.outline[1][0]) && /saisons/i.test(read.outline[2][0]) && read.outline[2][1] === 2, JSON.stringify(read.outline));
  ok("export : liens gardés", read.dests.join() === "1,2" && read.uris.length === 2 && read.uris[0] === "https://example.org/doc%20one?a=(1)", JSON.stringify(read));
  await page.context().close();

  page = await open({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  await word(page, /^cycle/).tap();
  await page.waitForSelector("#gloss-link:not([hidden])");
  ok("au doigt : la bulle traduit et montre le lien", (await page.locator("#gloss-link").innerText()).trim() === "Page 2" && (await current(page)) === 1);
  await page.waitForFunction(() => /cycle/i.test(document.getElementById("bubble-text").textContent), null, { timeout: 60000 });
  await page.screenshot({ path: "/tmp/lectio-tests/liens-tel.png" });
  await page.locator("#gloss-link").tap();
  await page.waitForTimeout(700);
  ok("au doigt : le bouton suit le lien", (await current(page)) === 2);
  await page.locator(".toast button").tap();
  await page.waitForSelector(".text-block[data-link]");
  await page.waitForTimeout(500);
  await word(page, /^before/).tap();
  await page.waitForTimeout(400);
  ok("mot sans lien : pas de bouton", await page.locator("#gloss-link").isHidden());
  ok("aucune erreur", !errors.length, errors.join(" ; "));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
