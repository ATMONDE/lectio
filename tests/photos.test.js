// Photos : ouvertes comme un document, papier blanchi, texte lu et traduit ;
// partage depuis une autre application (service worker).
const { chromium } = require("playwright");
const fs = require("fs");
const { serve, IMAGES } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
const PHOTOS = ["IMG_2041.jpg", "IMG_2042.jpg"].map((name) => `${IMAGES}/${name}`);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const fresh = async (options = {}) => {
    const page = await (await browser.newContext({ viewport: { width: 1100, height: 900 }, ...options })).newPage();
    page.on("pageerror", (e) => {
      console.error("ÉCHEC", e.message);
      process.exit(1);
    });
    await page.goto(site.url);
    await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
    return page;
  };
  const textOf = (page, num) =>
    page.evaluate((n) => [...document.querySelectorAll(`.page-wrapper[data-page-num="${n}"] .text-block`)].map((e) => e.textContent).join(" ").replace(/\s+/g, " "), num);

  let page = await fresh({ serviceWorkers: "block" });
  await page.setInputFiles("#file-input", PHOTOS);
  await page.waitForSelector(".text-block", { timeout: 40000 });
  const first = await textOf(page, 1);
  ok("photo mal éclairée : texte lu", /river is long and quiet/.test(first) && /birds live near the water/.test(first) && /play on the bridge/.test(first), first);
  const info = await page.evaluate(async () => {
    const { state } = await import("/src/state.js");
    const { canvas } = state.pageState.get(1);
    const px = (x, y) => canvas.getContext("2d").getImageData(Math.round(canvas.width * x), Math.round(canvas.height * y), 1, 1).data[0];
    return { title: state.currentDocMeta.title, pages: state.pdfDoc.numPages, kept: state.currentDocMeta.inLibrary, paper: [px(0.05, 0.05), px(0.95, 0.5), px(0.95, 0.95)] };
  });
  ok("deux photos, un document, titre daté", info.pages === 2 && info.kept && /^Photos du \d/.test(info.title), JSON.stringify(info));
  ok("ombre effacée", info.paper.every((v) => v > 228), info.paper.join(" "));
  await page.evaluate(async () => (await import("/src/pdf-viewer.js")).goToPage(2));
  await page.waitForSelector('.page-wrapper[data-page-num="2"] .text-block', { timeout: 40000 });
  const second = await textOf(page, 2);
  const upright = await page.evaluate(() => { const w = document.querySelector('.page-wrapper[data-page-num="2"]'); return w.offsetHeight > w.offsetWidth; });
  ok("photo couchée : remise droite et lue", upright && /market opens in the morning/.test(second), second);
  await page.keyboard.press("t");
  await page.waitForFunction(() => { const l = [...document.querySelectorAll(".overlay-line")]; return l.length > 1 && !l.some((x) => x.classList.contains("is-pending")); }, null, { timeout: 40000 });
  const translated = await page.evaluate(() => [...document.querySelectorAll(".overlay-line")].map((e) => e.textContent).join(" "));
  ok("photo traduite", /marché/i.test(translated) && /pain/i.test(translated), translated);
  await page.context().close();

  page = await fresh({ serviceWorkers: "block" });
  await page.setInputFiles("#file-input", ["IMG_2050.jpg", "IMG_2051.jpg"].map((name) => `${IMAGES}/${name}`));
  await page.waitForSelector(".text-block", { timeout: 40000 });
  const flat = await textOf(page, 1);
  const shape = await page.evaluate(async () => {
    const { state } = await import("/src/state.js");
    const { canvas, paragraphs } = state.pageState.get(1);
    const corner = [...canvas.getContext("2d").getImageData(8, 8, 1, 1).data];
    const { textSlope } = await import("/src/straighten.js");
    return { ratio: canvas.height / canvas.width, corner, slope: textSlope(canvas), lines: paragraphs.length };
  });
  ok("photo de biais : feuille détourée et remise à plat", shape.corner.slice(0, 3).every((v) => v > 215) && Math.abs(shape.slope) < 0.5 && shape.ratio > 1.15 && shape.ratio < 1.6, JSON.stringify(shape));
  ok("photo de biais : texte lu", /garden was full of light/.test(flat) && /rain came at last/.test(flat), flat);
  await page.screenshot({ path: `${IMAGES}/redressee.png` });
  await page.evaluate(async () => (await import("/src/pdf-viewer.js")).goToPage(2));
  await page.waitForSelector('.page-wrapper[data-page-num="2"] .text-block', { timeout: 40000 });
  const level = await page.evaluate(async () => (await import("/src/straighten.js")).textSlope((await import("/src/state.js")).state.pageState.get(2).canvas));
  ok("page penchée : lignes remises droites", level === 0 && /old man watered the roses/.test(await textOf(page, 2)), String(level));
  await page.context().close();

  page = await fresh({ serviceWorkers: "block" });
  // Coller une capture : une affiche sombre garde ses couleurs.
  await page.evaluate((data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([bytes], "Affiche concert.png", { type: "image/png" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
  }, fs.readFileSync(`${IMAGES}/Affiche concert.png`).toString("base64"));
  await page.waitForSelector(".pdf-canvas", { timeout: 60000 });
  const poster = await page.evaluate(async () => {
    const { state } = await import("/src/state.js");
    return { title: state.currentDocMeta.title, px: [...state.pageState.get(1).canvas.getContext("2d").getImageData(20, 20, 1, 1).data] };
  });
  ok("collée : titre gardé, couleurs intactes", poster.title === "Affiche concert" && poster.px[2] > poster.px[0] + 25 && poster.px[0] < 60, JSON.stringify(poster));
  await page.setInputFiles("#file-input", { name: "archive.zip", mimeType: "application/zip", buffer: Buffer.from("PK") });
  await page.waitForSelector(".toast-error");
  ok("autre fichier : refus clair", /PDF, Word, EPUB, textes et photos/.test(await page.locator(".toast-error").innerText()));
  await page.context().close();

  page = await fresh();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await page.evaluate((data) => {
    const form = Object.assign(document.createElement("form"), { method: "POST", enctype: "multipart/form-data", action: "./partage" });
    const input = Object.assign(document.createElement("input"), { type: "file", name: "files" });
    const list = new DataTransfer();
    list.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "Leçon d'été.jpg", { type: "image/jpeg" }));
    input.files = list.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  }, fs.readFileSync(PHOTOS[0]).toString("base64"));
  await page.waitForSelector(".pdf-canvas", { timeout: 60000 });
  const shared = await page.evaluate(async () => ({ title: (await import("/src/state.js")).state.currentDocMeta.title, url: location.search, left: await caches.has("lectio-partage") }));
  ok("partagée depuis une autre application", shared.title === "Leçon d'été" && !shared.url && !shared.left, JSON.stringify(shared));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
