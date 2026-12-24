// Le design : couleurs à un seul endroit, charte Atmonde, contrastes.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const { serve } = require("./serveur");
const ROOT = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, pass ? "" : info);
(async () => {
  const sheets = fs.readdirSync(path.join(ROOT, "src/styles")).map((name) => `src/styles/${name}`);
  const hard = sheets.flatMap((file) => read(file).split("\n").filter((line) => /#[0-9a-f]{3,8}\b(?!.*\{)|oklch\(\s*\d|rgba?\(/i.test(line)).map((line) => `${file} ${line.trim()}`));
  ok("aucune couleur hors des jetons", !hard.length, hard.join(" | "));
  const all = ["src/design/tokens.css", ...sheets];
  const [html, worker] = [read("index.html"), read("sw.js")];
  const missing = all.filter((file) => !html.includes(`href="${file}"`) || !worker.includes(`"./${file}"`));
  ok("chaque feuille est chargée, et gardée hors connexion", !missing.length, missing.join(" "));
  const modules = fs.readdirSync(path.join(ROOT, "src")).filter((name) => name.endsWith(".js") && !worker.includes(`"./src/${name}"`));
  ok("chaque module est gardé hors connexion", !modules.length, modules.join(" "));
  // Un module que personne n'importe ne fait rien, sans erreur visible.
  const reached = new Set();
  const visit = (name) => {
    if (reached.has(name)) return;
    reached.add(name);
    for (const [, next] of read(`src/${name}`).matchAll(/(?:from |import |import\()"\.\/([\w-]+\.js)"/g)) visit(next);
  };
  ["main.js", "theme-boot.js"].forEach(visit);
  const lost = fs.readdirSync(path.join(ROOT, "src")).filter((name) => name.endsWith(".js") && !reached.has(name));
  ok("chaque module est relié à l'application", !lost.length, lost.join(" "));
  const tokens = read("src/design/tokens.css");
  ok("couleurs de la charte", /--nuit: #0b1221/.test(tokens) && /--onde: #3b5bff/.test(tokens));
  const desk = /--desk: (#\w+)/.exec(tokens)[1];
  ok("même fond pour l'application installée", html.includes(`content="${desk}"`) && read("manifest.webmanifest").split(desk).length === 3);

  const site = await serve();
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
  await page.addInitScript(() => localStorage.setItem("lectio:appearance", JSON.stringify({ theme: "paper", ink: "bordeaux" })));
  await page.goto(site.url);
  ok("ancien réglage par défaut : bleu onde", (await page.evaluate(() => document.documentElement.dataset.ink)) === "onde");
  const weak = await page.evaluate(async () => {
    const { INKS } = await import("/src/appearance.js");
    const root = document.documentElement;
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const probe = document.body.appendChild(document.createElement("i"));
    const light = (name) => {
      probe.style.color = `var(${name})`;
      ctx.fillStyle = getComputedStyle(probe).color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const pairs = [];
    for (const back of ["--desk", "--surface", "--page"]) for (const text of ["--text", "--text-muted", "--accent-text", "--accent-strong", "--danger"]) pairs.push([text, back, 4.5]);
    pairs.push(["--on-accent", "--accent", 4.5], ["--on-accent", "--accent-press", 4], ["--accent-text", "--accent-wash", 4.5], ["--accent-text", "--accent-tint", 4.5], ["--rule-strong", "--surface", 3], ["--accent", "--desk", 3], ["--accent", "--surface", 3]);
    const out = [];
    for (const theme of ["paper", "sepia", "night"]) for (const { value } of INKS) {
      Object.assign(root.dataset, { theme, ink: value });
      for (const [a, b, min] of pairs) {
        const [x, y] = [light(a), light(b)];
        const ratio = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
        if (ratio < min) out.push(`${theme}/${value} ${a} sur ${b} : ${ratio.toFixed(2)}`);
      }
    }
    return out;
  });
  ok("contrastes lisibles, trois thèmes et cinq encres", !weak.length, weak.join(" | "));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
