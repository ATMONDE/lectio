// Mots touchés très vite, et tenue du texte traduit dans la page.
const { chromium, devices } = require("playwright");
const { serve, PDF, IMAGES } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const errors = [];
  const open = async (file, options) => {
    const page = await (await browser.newContext({ serviceWorkers: "block", ...options })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(site.url);
    await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
    await page.setInputFiles("#file-input", `${PDF}/${file}`);
    await page.waitForSelector(".text-block");
    await page.waitForTimeout(600);
    return page;
  };
  const pc = { viewport: { width: 1200, height: 900 } };

  // La bulle ne reste jamais en attente, et montre le dernier mot touché.
  let page = await open("chambers.pdf", pc);
  const words = [["energy", /énergie/i], ["antenna", /antenne/i], ["frequency", /fréquence/i], ["chamber", /chambre/i], ["wall", /paroi|mur/i], ["volume", /volume/i]];
  let good = 0;
  const bad = [];
  for (let round = 0; round < 8; round += 1) {
    const three = [0, 1, 2].map((i) => words[(round + i * 2) % words.length]);
    for (const [word] of three) {
      await page.evaluate((w) => [...document.querySelectorAll(".text-block")].find((s) => s.dataset.word === w).click(), word);
      await page.waitForTimeout(round * 15);
    }
    const done = await page
      .waitForFunction(() => { const b = document.getElementById("translation-bubble"); return !b.hidden && !b.classList.contains("is-loading"); }, null, { timeout: 30000 })
      .then(() => page.waitForTimeout(150))
      .then(() => page.locator("#translation-bubble").innerText())
      .catch(() => "bloquée");
    if (three[2][1].test(done)) good += 1;
    else bad.push(`${three[2][0]} : ${done.slice(0, 80)}`);
  }
  ok("huit enchaînements rapides", good === 8, bad.join(" | "));
  await page.context().close();

  // Paragraphes de même corps : une seule taille sur la page
  page = await open("colonnes.pdf", pc);
  await page.keyboard.press("t");
  await page.waitForFunction(() => { const l = [...document.querySelectorAll(".overlay-line")]; return l.length > 4 && !l.some((x) => x.classList.contains("is-pending")); }, null, { timeout: 90000 });
  await page.waitForTimeout(900);
  const sizes = await page.evaluate(() => [...new Set([...document.querySelectorAll(".overlay-line > span")].filter((s) => s.textContent.trim()).map((s) => parseFloat(getComputedStyle(s).fontSize).toFixed(1)))]);
  ok("une seule taille de texte", sizes.length === 1, sizes.join(" "));
  await page.context().close();

  for (const [tag, options] of [["ordinateur", pc], ["téléphone", devices["Pixel 7"]]])
    for (const file of ["colonnes.pdf", "chambers.pdf", "tab.pdf"]) {
      page = await open(file, options);
      await page.keyboard.press("t");
      await page.waitForFunction(() => { const l = [...document.querySelectorAll(".overlay-line")]; return l.length > 4 && !l.some((x) => x.classList.contains("is-pending")); }, null, { timeout: 90000 });
      await page.waitForTimeout(900);
      const r = await page.evaluate(() => {
        const first = document.querySelector('.page-wrapper[data-page-num="1"]');
        const layer = first.querySelector(".overlay-layer").getBoundingClientRect();
        const model = first.querySelector(".text-layer")._model;
        const out = { beyond: 0, clipped: 0, overlap: 0, sizes: [] };
        const boxes = [];
        first.querySelectorAll(".overlay-line > span").forEach((s) => {
          const b = s.getBoundingClientRect();
          if (!s.textContent.trim()) return;
          if (b.right > layer.right + 1 || b.left < layer.left - 1) out.beyond += 1;
          if (getComputedStyle(s.parentElement).overflow !== "visible") out.clipped += 1;
          const p = model[Number(s.parentElement.dataset.p)];
          if (p && p.text.length > 80) out.sizes.push(parseFloat(getComputedStyle(s).fontSize) / p.lines[0].height);
          boxes.push(b);
        });
        // Deux lignes l'une sur l'autre (plus de la moitié de la hauteur)
        boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
          const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (x > 4 && y > Math.min(a.height, b.height) * 0.6) out.overlap += 1;
        }));
        out.mean = out.sizes.reduce((x, y) => x + y, 0) / (out.sizes.length || 1);
        return out;
      });
      ok(`${tag}, ${file} : rien ne dépasse, ne se coupe ni se chevauche`, !r.beyond && !r.clipped && !r.overlap, JSON.stringify({ ...r, sizes: r.sizes.length }));
      ok(`${tag}, ${file} : corps du texte ≥ 80 % de l'original`, r.mean >= 0.8, `${Math.round(r.mean * 100)} %`);
      await page.screenshot({ path: `${IMAGES}/traduit-${tag}-${file}.png` });
      await page.context().close();
    }
  ok("aucune erreur", !errors.length, errors.join(" ; "));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
