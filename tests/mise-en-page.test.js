// « Tout traduire » sur des mises en page variées : sommaire, listes, notes,
// unités, noms propres, dates, bibliographie.
const { chromium } = require("playwright");
const { serve, PDF, IMAGES } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1000, height: 1300 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(site.url);
  await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
  await page.setInputFiles("#file-input", `${PDF}/varie.pdf`);
  await page.waitForSelector(".text-block");
  await page.keyboard.press("t");
  const read = async (num) => {
    await page.evaluate(async (n) => (await import("/src/pdf-viewer.js")).goToPage(n), num);
    await page.waitForFunction((n) => { const l = [...document.querySelectorAll(`.page-wrapper[data-page-num="${n}"] .overlay-line`)]; return l.length > 4 && !l.some((x) => x.classList.contains("is-pending")); }, num, { timeout: 60000 });
    await page.waitForTimeout(900);
    await page.locator(`.page-wrapper[data-page-num="${num}"]`).screenshot({ path: `${IMAGES}/mise-en-page-${num}.png` });
    return page.evaluate((n) => {
      const wrapper = document.querySelector(`.page-wrapper[data-page-num="${n}"]`);
      const left = wrapper.getBoundingClientRect().left;
      return [...wrapper.querySelectorAll(".overlay-line > span")].filter((s) => s.textContent.trim()).map((s) => ({ text: s.textContent.replace(/\u00a0/g, " "), left: Math.round(s.getBoundingClientRect().left - left), size: Math.round(parseFloat(getComputedStyle(s).fontSize)) }));
    }, num);
  };
  let lines = await read(1);
  const has = (re) => lines.some((l) => re.test(l.text));
  const list = lines.filter((l) => /^(La température|L'épaisseur|du calcul|calcul|L'air)/.test(l.text));
  ok("puces : le texte reste aligné, la puce est celle de la page", list.length >= 3 && new Set(list.map((l) => l.left)).size === 1 && !has(/•/), JSON.stringify(list));
  ok("numéros de liste en place", has(/^Éteignez/) && !has(/^1\./));
  ok("appel de note en exposant, avant le point", has(/façons¹\./), lines[1]?.text);
  ok("300 °C intact", has(/300 °C/) && !has(/oC/));
  ok("espace avant les deux-points", has(/^Rappelez-vous : /));

  const bold = await page.evaluate(() => [...document.querySelectorAll('.page-wrapper[data-page-num="1"] .overlay-line b')].map((b) => b.textContent).join(" "));
  ok("gras en début de paragraphe", bold === "Avertissement. Figure 2.", bold);
  lines = await read(2);
  const toc = lines.filter((l) => /Introduction|Matériaux|Préparation|Résultats|Références/.test(l.text));
  ok("sommaire : titres seuls, au corps de la page", toc.length === 5 && toc.every((l) => !/\.\.|\d$/.test(l.text) && l.size >= 14), JSON.stringify(toc));
  ok("nom propre : rien d'inventé", has(/^John Baker$/) && !has(/États/));
  ok("date traduite", has(/^12 mai 1980$/));
  ok("bibliographie laissée telle quelle", !has(/Smith|Brown/));

  lines = await read(3);
  ok("sommaire d'un seul bloc, ou à points espacés", has(/^Chaleur et énergie$/) && has(/^Eau froide$/), JSON.stringify(lines.slice(0, 3)));
  ok("liste serrée : un bloc par élément", has(/^• La porte est fermée\.$/) && has(/^• La fenêtre est ouverte\.$/) && has(/^• La lumière est allumée\.$/) && has(/^2\. Lisez le livre\.$/), lines.map((l) => l.text).join(" | "));
  ok("points de suspension dans une phrase : rien de coupé", has(/porte s'(?:est ouverte|ouvrit)|porte ouverte/) && has(/45°/) && has(/20 °C/));

  const styles = () => page.evaluate(() => [...document.querySelectorAll('.page-wrapper[data-page-num="3"] .overlay-line :is(b, i)')].map((e) => `${e.tagName} ${e.textContent}`).join(" "));
  const expected = /I facteur I (?:de I )?qualité.*B pertes B (?:de B )?paroi.*I mesuré/;
  ok("gras et italique au milieu d'une phrase", expected.test(await styles()), await styles());
  await page.click("#zoom-in-btn");
  await page.waitForTimeout(1800);
  ok("…gardés après un zoom", expected.test(await styles()), await styles());
  await page.click("#zoom-out-btn");
  await page.waitForTimeout(1200);

  // Liseuse : le sommaire sans ses numéros, la bibliographie en texte
  const reading = await page.evaluate(async () => {
    await (await import("/src/pdf-viewer.js")).goToPage(2);
    await (await import("/src/liseuse.js")).openLiseuse();
    const sheet = () => document.querySelector('.lis-page[data-page="2"]');
    for (let i = 0; i < 200 && !(sheet()?.querySelector(".lis-text") && !sheet().querySelector(".is-pending")); i += 1) await new Promise((r) => setTimeout(r, 100));
    return { figures: sheet().querySelectorAll(".lis-figure").length, text: [...sheet().querySelectorAll(".lis-translated")].map((e) => e.textContent).join(" | ") };
  });
  ok("liseuse", reading.figures <= 1 && /Smith and A\. Jones/.test(reading.text) && /Matériaux et méthodes \|/.test(reading.text), JSON.stringify(reading).slice(0, 500));
  // Liseuse : schéma entier avec ses étiquettes, gras et italique
  const sheet = async (n) => {
    await page.evaluate((num) => document.querySelector(`.lis-page[data-page="${num}"]`).scrollIntoView(), n);
    await page.waitForFunction((num) => {
      const el = document.querySelector(`.lis-page[data-page="${num}"]`);
      return el.querySelector(".lis-text") && !el.querySelector(".is-pending");
    }, n);
    await page.waitForTimeout(1200);
    return page.evaluate((num) => {
      const el = document.querySelector(`.lis-page[data-page="${num}"]`);
      return {
        texts: [...el.querySelectorAll(".lis-translated")].map((e) => e.textContent),
        styles: [...el.querySelectorAll(".lis-translated :is(b, i)")].map((e) => `${e.tagName} ${e.textContent}`).join(" | "),
        figures: [...el.querySelectorAll(".lis-figure img")].map((e) => e.naturalWidth / e.naturalHeight),
      };
    }, n);
  };
  const third = await sheet(3);
  ok("liseuse : gras et italique", /I facteur (?:de )?qualité \| B pertes (?:de )?paroi \| I .*mesuré/.test(third.styles), third.styles);
  const first = await sheet(1);
  ok("liseuse : schéma entier, étiquettes dedans", first.figures.length === 1 && first.figures[0] < 4 && !first.texts.some((t) => /^(?:mur|paroi) (?:intérieur|extérieur)/.test(t)), JSON.stringify(first.figures) + first.texts.join(" | ").slice(0, 600));
  ok("liseuse : début en gras", /B Avertissement\./.test(first.styles), first.styles);
  await page.click("#liseuse-close");
  await page.keyboard.press("t");
  await page.waitForTimeout(600);

  // Bulle : l'appel de note reste à la phrase d'avant
  const second = await page.evaluate(async () => {
    const { splitIntoSentencesWithOffsets } = await import("/src/text-layer.js");
    const text = "Heat is lost in three ways.¹ Most of it leaves by radiation.";
    const [a, b] = splitIntoSentencesWithOffsets(text, "en");
    return b.text === text.slice(b.textStart, b.end) && b.text.startsWith("Most") && a.end === b.start;
  });
  ok("appel de note hors de la phrase suivante", second);
  await page.click("#export-btn");
  await page.waitForTimeout(700);
  ok("export : pas d'infobulle à l'ouverture", await page.evaluate(() => document.querySelector(".tip")?.hidden !== false));
  ok("aucune erreur", !errors.length, errors.join(" ; "));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
