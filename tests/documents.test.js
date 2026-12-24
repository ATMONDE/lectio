// Word, EPUB, Markdown et texte : convertis sur l'appareil, puis lus comme un PDF.
const { chromium } = require("playwright");
const { serve, DOCUMENTS, IMAGES } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, pass ? "" : info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1200, height: 900 } })).newPage();
  page.on("pageerror", (e) => {
    console.error("ÉCHEC", e.message);
    process.exit(1);
  });
  await page.goto(site.url);
  await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
  const open = async (name) => {
    await page.evaluate(async () => void (window.before = (await import("/src/state.js")).state.pdfDoc));
    await page.setInputFiles("#file-input", `${DOCUMENTS}/${name}`);
    const ready = () => page.evaluate(async () => { const { state } = await import("/src/state.js"); return Boolean(state.pdfDoc && state.pdfDoc !== window.before && document.querySelector(".text-block")); });
    for (let tries = 0; !(await ready()); tries += 1) {
      if (tries > 100) throw new Error(`${name} ne s'ouvre pas : ${await page.locator("#toasts").innerText()}`);
      await page.waitForTimeout(200);
    }
    return page.evaluate(async () => {
      const { state } = await import("/src/state.js");
      const pages = [];
      const fonts = new Set();
      let links = 0;
      for (let n = 1; n <= state.pdfDoc.numPages; n += 1) {
        const p = await state.pdfDoc.getPage(n);
        const content = await p.getTextContent();
        pages.push(content.items.map((i) => i.str + (i.hasEOL ? " " : "")).join("").replace(/\s+/g, " "));
        links += (await p.getAnnotations()).length;
      }
      return { title: state.currentDocMeta.title, pages, links, outline: ((await state.pdfDoc.getOutline()) || []).map((o) => [o.title, o.items.map((i) => i.title)]) };
    });
  };
  const word = await open("river.docx");
  const text = word.pages[0] || "";
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${IMAGES}/word.png` });
  ok("Word : texte, gras et italique collés comme il faut", /The boat was very old, but the captain still trusted it every morning\./.test(text), text);
  ok("Word : listes", /•\s*Bring warm clothes/.test(text) && /1\.\s*Open the gate/.test(text) && /2\.\s*Follow the path/.test(text), text);
  ok("Word : tableau", /Animal.*Place.*Heron.*Reeds/.test(text), text);
  ok("Word : saut de page et autre alphabet", word.pages.length === 2 && /Река течёт медленно/.test(word.pages[1]), JSON.stringify(word.pages));
  ok("Word : sommaire", /Along the water/.test(JSON.stringify(word.outline)) && /Return home/.test(JSON.stringify(word.outline)), JSON.stringify(word.outline));
  await page.evaluate(async () => (await import("/src/pdf-viewer.js")).goToPage(1));
  await page.keyboard.press("t");
  await page.waitForFunction(() => { const l = [...document.querySelectorAll(".overlay-line")]; return l.length > 5 && !l.some((x) => x.classList.contains("is-pending")); }, null, { timeout: 60000 });
  const fr = await page.evaluate(() => [...document.querySelectorAll(".overlay-line")].map((e) => e.textContent).join(" "));
  ok("Word : chaque case traduite à part", /Héron/i.test(fr) && !/Heron Reeds|Lieu pour animaux/i.test(fr), fr);
  ok("Word : traduit", /bateau/i.test(fr) && /capitaine/i.test(fr), fr);
  await page.screenshot({ path: `${IMAGES}/word-fr.png` });
  await page.keyboard.press("t");

  const book = await open("livre.epub");
  ok("EPUB : titre et ordre des chapitres", book.title === "The Old Lighthouse" && /Chapter One The lamp was never dark/.test(book.pages[0]) && /Chapter Two/.test(book.pages[1]), JSON.stringify(book));
  ok("EPUB : aucun script du livre ne s'exécute", !(await page.evaluate(() => window.hacked)));
  const md = await open("notes.md");
  ok("Markdown : mise en forme, lien, tableau, code", /The fox is quick and wild\. It runs at night/.test(md.pages[0]) && /Owl\s*3/.test(md.pages[0]) && /let a = 1;/.test(md.pages[0]) && !/\*\*|\]\(/.test(md.pages[0]) && md.links === 1, JSON.stringify(md));
  const letter = await open("lettre.txt");
  ok("texte ancien (Windows) : accents", /L'été a été très beau cette année à la campagne/.test(letter.pages[0]), letter.pages[0]);
  for (const [kind, name] of [["LibreOffice", "river.odt"], ["RTF", "river.rtf"]]) {
    const same = await open(name);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${IMAGES}/${name}.png` });
    const all = same.pages.join(" ");
    ok(`${kind} : texte et accents`, /The boat was very old, but the captain still trusted it every morning – “his” café\./.test(all) && /Река течёт медленно/.test(all), all);
    ok(`${kind} : listes et tableau`, /•\s*Bring warm clothes\s*•/.test(all) && /1\.\s*Open the gate\s*2\.\s*Follow/.test(all) && /Animal.*Place.*Heron.*Reeds/.test(all), all);
    ok(`${kind} : sommaire et saut de page`, same.pages.length === 2 && JSON.stringify(same.outline) === JSON.stringify(word.outline), JSON.stringify([same.outline, word.outline, same.pages.length]));
  }
  const rtf = await open("word.rtf");
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${IMAGES}/word.rtf.png` });
  const all = rtf.pages.join(" ");
  ok("RTF de Word : codages, lien, note", /The café is “open” and very calm¹\. See the page\./.test(all) && /Река/.test(all) && /¹\s+Only in summer/.test(all) && rtf.links === 1, JSON.stringify(rtf));
  ok("RTF de Word : liste, tableau, rien de caché", /1\.\s*First step/.test(all) && /Bird\s*Count\s*Owl\s*Three\s*The end/.test(all) && !/hidden|Secret|lire|tete/.test(all), all);
  await page.setInputFiles("#file-input", `${DOCUMENTS}/casse.docx`);
  await page.waitForSelector(".toast-error");
  ok("fichier abîmé : message clair", /Word n'a pas pu être lu/.test(await page.locator(".toast-error").innerText()));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
