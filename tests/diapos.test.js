// PowerPoint : chaque diapositive devient une page, à sa mise en page, puis se traduit.
const { chromium } = require("playwright");
const { serve, DOCUMENTS, IMAGES } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, pass ? "" : info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1300, height: 900 } })).newPage();
  page.on("pageerror", (e) => {
    console.error("ÉCHEC", e.message);
    process.exit(1);
  });
  await page.goto(site.url);
  await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
  await page.setInputFiles("#file-input", `${DOCUMENTS}/cours.pptx`);
  await page.waitForSelector(".text-block", { timeout: 30000 });
  const deck = await page.evaluate(async () => {
    const { state } = await import("/src/state.js");
    const doc = state.pdfDoc;
    const pages = [];
    let links = 0;
    for (let n = 1; n <= doc.numPages; n += 1) {
      const p = await doc.getPage(n);
      const { items } = await p.getTextContent();
      pages.push(items.map((i) => i.str).join(" ").replace(/\s+/g, " "));
      links += (await p.getAnnotations()).length;
    }
    const { width, height } = (await doc.getPage(1)).getViewport({ scale: 1 });
    return { pages, links, ratio: width / height, outline: (await doc.getOutline()).map((o) => o.title) };
  });
  ok("une page par diapositive, sans la masquée, au bon format", deck.pages.length === 6 && Math.abs(deck.ratio - 16 / 9) < 0.01, JSON.stringify(deck));
  ok("titres → sommaire", deck.outline.join("|") === "Reverberation chambers|Why use a metal room?|How the test works|Results|More charts|Turned", deck.outline.join("|"));
  ok("puces, sous-puces et lien", /•\s*The walls reflect every wave\..*–\s*A rotating stirrer/.test(deck.pages[1]) && deck.links === 1, deck.pages[1]);
  ok("formes, groupe et exposant", /Generator.*Antenna.*Receiver/.test(deck.pages[2]) && /signal is weak/.test(deck.pages[2]) && /as r² grows/.test(deck.pages[2]), deck.pages[2]);
  ok("tableau et graphique", /Frequency.*Large/.test(deck.pages[3]) && /Rain.*Spring.*Summer/.test(deck.pages[3]), deck.pages[3]);

  const go = async (n) => {
    await page.evaluate(async (num) => (await import("/src/pdf-viewer.js")).goToPage(num), n);
    await page.waitForSelector(`.page-wrapper[data-page-num="${n}"] .text-block`);
    await page.waitForTimeout(500);
  };
  await go(3);
  const colors = await page.evaluate(async () => {
    const { state } = await import("/src/state.js");
    const { canvas } = state.pageState.get(3);
    const at = (x, y) => [...canvas.getContext("2d").getImageData((x / 13.333) * canvas.width, (y / 7.5) * canvas.height, 1, 1).data].slice(0, 3);
    return { disc: at(2.8, 5.45), corner: at(1.36, 4.76), bar: at(0.95, 4.6) };
  });
  ok("image transparente posée sur son fond", colors.disc[0] > 170 && colors.disc[1] < 60 && Math.abs(colors.corner[2] - colors.bar[2]) < 12, JSON.stringify(colors));
  await go(6);
  const turned = await page.evaluate(async () => {
    const { state } = await import("/src/state.js");
    const { canvas, paragraphs } = state.pageState.get(6);
    const at = (x, y) => [...canvas.getContext("2d").getImageData((x / 13.333) * canvas.width, (y / 7.5) * canvas.height, 1, 1).data].slice(0, 3);
    return { top: at(2.5, 2.3), bottom: at(2.5, 4.7), texts: paragraphs.map((p) => p.text) };
  });
  ok("image tournée d'un quart de tour", turned.top[0] > 180 && turned.bottom[2] > 150 && turned.bottom[0] < 80, JSON.stringify(turned));
  await page.screenshot({ path: `${IMAGES}/diapo-tournee.png` });
  await go(2);
  await page.keyboard.press("t");
  const lines = '.page-wrapper[data-page-num="2"] .overlay-line';
  await page.waitForFunction((q) => { const l = [...document.querySelectorAll(q)]; return l.length > 4 && !l.some((x) => x.classList.contains("is-pending")); }, lines, { timeout: 60000 });
  const fr = await page.evaluate((q) => [...document.querySelectorAll(q)].map((l) => l.textContent).join(" "), lines);
  ok("diapositive traduite", /murs/i.test(fr) && /onde|vague/i.test(fr), fr);
  const model = await page.evaluate(async () => (await import("/src/state.js")).state.pageState.get(2).paragraphs.map((p) => p.text));
  ok("chaque sous-puce est un paragraphe", model.filter((t) => /^[•–]/.test(t)).length === 5, JSON.stringify(model));
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${IMAGES}/diapo-fr.png` });
  await go(3);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${IMAGES}/diapo-fr3.png` });
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
