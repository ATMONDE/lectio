// Gestes : balayer pour tourner la page, appui long pour revoir l'original.
const { chromium } = require("playwright");
const { serve, PDF } = require("./serveur");
const ok = (name, pass, info = "") => console.log(pass ? "PASS" : "FAIL", name, pass ? "" : info);
(async () => {
  const site = await serve();
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true })).newPage();
  page.on("pageerror", (e) => {
    console.error("ÉCHEC", e.message);
    process.exit(1);
  });
  await page.goto(site.url);
  await page.evaluate(() => localStorage.setItem("lectio:install-dismissed", "1"));
  await page.setInputFiles("#file-input", `${PDF}/varie.pdf`);
  await page.waitForSelector(".text-block");
  const touch = await page.context().newCDPSession(page);
  const send = (type, x, y) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const swipe = async (from, to) => {
    await send("touchStart", from, 300);
    for (let i = 1; i <= 5; i += 1) await send("touchMove", from + ((to - from) * i) / 5, 300);
    await send("touchEnd");
    await page.waitForTimeout(900);
  };
  const current = () => page.evaluate(async () => (await import("/src/state.js")).state.currentPage);
  await swipe(320, 80);
  ok("balayer à gauche : page suivante", (await current()) === 2, String(await current()));
  await swipe(80, 320);
  ok("balayer à droite : page précédente", (await current()) === 1, String(await current()));

  await page.evaluate(() => document.getElementById("translate-doc-btn").click());
  await page.waitForFunction(() => {
    const lines = [...document.querySelectorAll(".overlay-line")];
    return lines.length > 5 && !lines.some((line) => line.classList.contains("is-pending"));
  }, null, { timeout: 60000 });
  await page.waitForTimeout(600);
  const at = await page.locator(".text-block", { hasText: /^energy/ }).first().boundingBox();
  await send("touchStart", at.x + 5, at.y + 3);
  await page.waitForTimeout(700);
  const during = await page.locator(".is-peeking").count();
  await send("touchEnd");
  await page.waitForTimeout(300);
  ok("appui long : l'original, puis la traduction", during > 0 && !(await page.locator(".is-peeking").count()), String(during));
  ok("relâcher n'ouvre pas la bulle", !(await page.locator("#gloss:visible, .gloss:visible").count()));
  await browser.close();
  site.close();
})().catch((e) => {
  console.error("ÉCHEC", e.message.slice(0, 500));
  process.exit(1);
});
