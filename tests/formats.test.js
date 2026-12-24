// PDF protégé, EPUB, sauvegarde, thème de nuit.
const { chromium } = require("playwright");
const fs = require("fs");
const { execFileSync } = require("child_process");
const { serve, PDF, IMAGES } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const errors = [];
  const fresh = async () => {
    const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1200, height: 900 } })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(site.url);
    await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
    return page;
  };

  let page = await fresh();
  await page.setInputFiles("#file-input", `${PDF}/protege.pdf`);
  await page.waitForSelector("#password-dialog[open]");
  await page.fill("#password-input", "faux");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#password-dialog.is-wrong[open]");
  ok("PDF protégé : mauvais mot de passe signalé", true);
  await page.fill("#password-input", "sesame");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".text-block");
  ok("PDF protégé : bon mot de passe", (await page.locator(".text-block").count()) > 40);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }).includes("sesame"));
  ok("mot de passe jamais enregistré", !stored);
  await page.context().close();

  page = await fresh();
  await page.setInputFiles("#file-input", `${PDF}/tab.pdf`);
  await page.waitForSelector(".text-block");
  await page.waitForTimeout(500);
  await page.click("#export-btn");
  await page.waitForSelector("#export-dialog[open]");
  await page.locator('input[name="export-format"][value="epub"]').check({ force: true });
  const saved = page.waitForEvent("download", { timeout: 120000 });
  await page.click("#export-go");
  const book = `${IMAGES}/livre.epub`;
  await (await saved).saveAs(book);
  const inside = execFileSync("python3", ["-I", "-c", "import sys,zipfile,xml.dom.minidom as x\nz=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None\nassert z.namelist()[0]=='mimetype'\n[x.parseString(z.read(n)) for n in z.namelist() if n.endswith(('.xhtml','.opf','.xml','.ncx'))]\nprint(' '.join(z.read(n).decode() for n in z.namelist() if n.endswith('.xhtml')))", book]).toString();
  const cover = execFileSync("python3", ["-I", "-c", "import sys,zipfile,io\nfrom PIL import Image\nz=zipfile.ZipFile(sys.argv[1]);n=[n for n in z.namelist() if 'cover.' in n][0];print(Image.open(io.BytesIO(z.read(n))).size)", book]).toString();
  ok("EPUB : couverture lisible", /\d{2,}, \d{2,}/.test(cover), cover.trim());
  ok("EPUB valide et traduit", /cuivre/.test(inside) && /<img/.test(inside));

  // Sauvegarde, puis restauration sur un appareil neuf
  const backup = await page.evaluate(async () => {
    const db = await import("/src/db.js");
    const [doc] = await db.listDocuments();
    await db.addHighlight({ id: crypto.randomUUID(), documentId: doc.id, sourceText: "copper", translatedText: "cuivre", page: 1, createdAt: Date.now() });
    (await import("/src/glossary.js")).setTerm("en", "fr", "copper", "le cuivre rouge");
    const { blob } = await (await import("/src/backup.js")).makeBackup();
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  await page.context().close();
  page = await fresh();
  const back = await page.evaluate(async (bytes) => {
    await (await import("/src/backup.js")).restoreBackup(new File([new Uint8Array(bytes)], "b.lectio"));
    const db = await import("/src/db.js");
    const docs = await db.listDocuments();
    return { docs: docs.length, file: Boolean(await db.getDocumentFile(docs[0].id)), marks: (await db.listAllHighlights()).length, term: (await import("/src/glossary.js")).allGlossary()[0]?.tgt };
  }, backup);
  ok("sauvegarde restaurée ailleurs", back.docs === 1 && back.file && back.marks === 1 && /cuivre rouge/.test(back.term), JSON.stringify(back));

  // Nuit : le papier devient sombre, le texte reste lisible
  await page.evaluate(async () => (await import("/src/appearance.js")).setAppearance({ theme: "night" }));
  await page.setInputFiles("#file-input", `${PDF}/tab.pdf`);
  await page.waitForSelector(".text-block");
  await page.waitForTimeout(900);
  const shot = `${IMAGES}/nuit.png`;
  await page.locator(".page-wrapper").first().screenshot({ path: shot });
  const [paper, ink] = JSON.parse(execFileSync("python3", ["-I", "-c", "import sys,json\nfrom PIL import Image\ni=Image.open(sys.argv[1]).convert('L');h=i.histogram();print(json.dumps([max(range(256),key=lambda k:h[k]),max(k for k in range(256) if sum(h[k:])>300)]))", shot]));
  ok("nuit : papier sombre, encre claire", paper < 70 && ink > 180, `papier ${paper}, encre ${ink}`);
  ok("aucune erreur", !errors.length, errors.join(" ; "));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
