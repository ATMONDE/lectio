// Pannes : chaque message dit la vraie cause ; reprise après un plantage ;
// lecture à voix haute (voix simulée) ; noms des boutons.
const { chromium, devices } = require("playwright");
const { serve, PDF } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const errors = [];
  const open = async (init, before) => {
    const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1200, height: 900 } })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    if (init) await page.addInitScript(init);
    await before?.(page);
    await page.goto(site.url);
    await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
    await page.setInputFiles("#file-input", `${PDF}/tab.pdf`);
    await page.waitForSelector(".text-block");
    await page.waitForTimeout(500);
    return page;
  };
  const exportAs = async (page, format) => {
    await page.click("#export-btn");
    await page.waitForSelector("#export-dialog[open]");
    await page.locator(`input[name="export-format"][value="${format}"]`).check({ force: true });
    await page.click("#export-go");
  };
  const failure = (page) => page.waitForFunction(() => /L'export a échoué.*/.exec(document.body.innerText)?.[0], null, { timeout: 90000 }).then((h) => h.jsonValue());

  let page = await open(null, (p) => p.route("**/models/**", (r) => r.abort()));
  await exportAs(page, "pdf");
  let said = await failure(page);
  ok("traducteur injoignable : c'est dit", /traducteur n'a pas pu être téléchargé/.test(said), said);
  await page.context().close();

  page = await open(() => {
    HTMLCanvasElement.prototype.toBlob = () => {
      throw new TypeError("Failed to fetch");
    };
  });
  await exportAs(page, "pdf");
  said = await failure(page);
  ok("autre panne : le traducteur n'est pas accusé", !/traducteur|Failed/.test(said) && /Réessaie/.test(said), said);
  await page.context().close();

  page = await open(() => {
    Cache.prototype.put = () => Promise.reject(new DOMException("plein", "QuotaExceededError"));
  });
  const full = await page.evaluate(async () => (await import("/src/translate.js")).translateText("The chamber is large.", "en", "fr").catch((e) => `ERREUR ${e.message}`));
  ok("appareil plein : la traduction marche quand même", /chambre/i.test(full), full);

  // Téléphone : un seul traducteur en mémoire à la fois
  const phone = await (await browser.newContext({ serviceWorkers: "block", ...devices["Pixel 7"] })).newPage();
  phone.on("pageerror", (e) => errors.push(e.message));
  await phone.goto(site.url);
  const pairs = await phone.evaluate(async () => {
    const m = await import("/src/translate.js");
    const ready = () => ["en-fr", "fr-en"].filter((p) => m.isEngineReady(...p.split("-"))).join();
    const out = [];
    for (const [a, z, text] of [["en", "fr", "The wall is thick."], ["fr", "en", "Le mur est épais."], ["en", "fr", "The wall is old."]]) {
      const said = await m.translateText(text, a, z, { onEngineNeeded: () => m.loadEngine(a, z) });
      out.push(`${ready()} ${said}`);
    }
    return out;
  });
  ok("téléphone : un seul traducteur à la fois", /^en-fr .*épais/.test(pairs[0]) && /^fr-en .*thick/.test(pairs[1]) && /^en-fr .*vieu|^en-fr .*ancien/.test(pairs[2]), pairs.join(" | "));
  await phone.context().close();

  // Onglet tué par le système pendant une opération lourde
  await page.evaluate(() => {
    window.addEventListener("pagehide", () => localStorage.setItem("lectio:steps", JSON.stringify([{ id: 1, tab: sessionStorage.getItem("lectio:tab"), label: "page 3", t: Date.now() }])));
  });
  await page.reload();
  await page.waitForTimeout(800);
  const after = await page.evaluate(async () => ({ safe: (await import("/src/device.js")).isSafeMode(), text: document.body.innerText }));
  ok("après un plantage : mode économe, et c'est dit", after.safe && /pendant : page 3/.test(after.text));
  await page.context().close();
  page = await open();
  await page.reload();
  await page.waitForTimeout(800);
  ok("simple rechargement : pas de mode économe", !(await page.evaluate(async () => (await import("/src/device.js")).isSafeMode())));
  await page.context().close();

  // Voix simulée
  const voice = () => {
    window.spoken = [];
    window.voiceError = null;
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, "speechSynthesis", { value: {
      getVoices: () => [], cancel() {},
      speak(u) {
        window.spoken.push([u.lang, u.text]);
        setTimeout(() => (window.voiceError ? u.onerror({ error: window.voiceError }) : u.onend()), 60);
      },
    } });
  };
  page = await open(voice);
  await page.keyboard.press("l");
  await page.waitForSelector("#liseuse-listen", { state: "visible" });
  await page.click("#liseuse-listen");
  await page.waitForFunction(() => window.spoken.length >= 4, null, { timeout: 60000 });
  const spoken = await page.evaluate(() => ({ list: window.spoken, marked: document.querySelectorAll(".is-spoken").length }));
  ok("lecture : en français, phrases courtes, texte suivi", spoken.list.every(([lang, text]) => lang === "fr-FR" && text.length < 400) && spoken.marked <= 1, spoken.list[0].join(" "));
  await page.click("#liseuse-listen");
  await page.waitForTimeout(400);
  const count = await page.evaluate(() => window.spoken.length);
  await page.waitForTimeout(600);
  ok("lecture : le bouton l'arrête", (await page.evaluate(() => window.spoken.length)) === count && !(await page.locator(".is-spoken").count()));
  for (const [error, expected] of [["language-unavailable", /Aucune voix français/], ["audio-busy", /lecture s'est arrêtée/]]) {
    await page.evaluate((e) => (window.voiceError = e), error);
    await page.click("#liseuse-listen");
    const shown = await page.waitForFunction((re) => new RegExp(re).test(document.body.innerText), expected.source, { timeout: 15000 }).then(() => true, () => false);
    ok(`lecture, ${error} : la bonne raison`, shown);
  }

  const bare = await page.evaluate(() => {
    const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
    return {
      noName: [...document.querySelectorAll("button, a[href], input:not([type=hidden]):not([type=file]), select")]
        .filter((e) => !(e.getAttribute("aria-label") || e.getAttribute("aria-labelledby") || e.title || e.textContent.trim() || e.labels?.length)).map((e) => e.id || e.className),
      twice: ids.filter((id, i) => ids.indexOf(id) !== i),
      noAlt: [...document.images].filter((i) => !i.hasAttribute("alt")).length,
    };
  });
  ok("chaque bouton a un nom, chaque identifiant est unique", !bare.noName.length && !bare.twice.length && !bare.noAlt, JSON.stringify(bare));
  ok("aucune erreur", !errors.length, errors.join(" ; "));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
