// Infobulles : l'interface parle en icônes, leur nom (et leur raccourci) vient
// au survol, au clavier ou par un appui long. Remplace l'attribut `title` du
// navigateur, lent, minuscule et absent des écrans tactiles.
const tip = document.createElement("div");
tip.className = "tip";
tip.setAttribute("role", "presentation");
tip.hidden = true;
let timer = null;
let owner = null;

function textOf(el) {
  // `title` peut être récrit par l'application : repris à chaque fois.
  if (el.title) {
    el.dataset.tip = el.title;
    el.removeAttribute("title");
  }
  return el.dataset.tip || "";
}
const target = (node) => node?.closest?.("[title], [data-tip]");

function show(el) {
  const text = textOf(el);
  if (!text || !el.isConnected) return;
  owner = el;
  const [, name, key] = /^(.*?)(?: \((.{1,8})\))?$/u.exec(text) || [null, text];
  tip.textContent = name;
  if (key) {
    const kbd = document.createElement("kbd");
    kbd.textContent = key;
    tip.append(kbd);
  }
  (el.closest("dialog[open]") || document.body).append(tip);
  tip.hidden = false;
  const box = el.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = tip;
  const left = Math.min(window.innerWidth - width - 6, Math.max(6, box.left + box.width / 2 - width / 2));
  const above = box.top - height - 8;
  tip.style.left = `${left}px`;
  tip.style.top = `${above > 4 && box.top > window.innerHeight / 2 ? above : box.bottom + 8}px`;
}
function hide() {
  clearTimeout(timer);
  owner = null;
  tip.hidden = true;
}

document.addEventListener("pointerover", (event) => {
  if (event.pointerType !== "mouse") return;
  const el = target(event.target);
  if (!el || el === owner) return;
  const warm = !tip.hidden; // déjà en train de parcourir les icônes : immédiat
  hide();
  textOf(el); // retire tout de suite l'infobulle du navigateur
  timer = setTimeout(show, warm ? 0 : 420, el);
});
document.addEventListener("pointerout", (event) => {
  const el = target(event.target);
  if (el && !el.contains(event.relatedTarget)) {
    clearTimeout(timer);
    timer = setTimeout(hide, 60);
  }
});
// (Au clavier seulement : une fenêtre qui s'ouvre place le focus toute seule.)
let tabbed = 0;
document.addEventListener("keydown", (event) => {
  if (/^(?:Tab|Arrow|Home|End)/.test(event.key)) tabbed = event.timeStamp;
}, true);
document.addEventListener("focusin", (event) => {
  const el = target(event.target);
  if (el && event.timeStamp - tabbed < 400 && event.target.matches(":focus-visible")) show(el);
});
document.addEventListener("focusout", hide);
document.addEventListener("scroll", hide, { capture: true, passive: true });
document.addEventListener("keydown", hide);

// Au doigt : appui long sur une icône. Le relâchement ne la déclenche pas.
let held = false;
document.addEventListener("pointerdown", (event) => {
  hide();
  held = false;
  const el = event.pointerType === "touch" && target(event.target);
  if (!el || !el.closest("button, label, a, .settings-row")) return;
  timer = setTimeout(() => {
    held = true;
    show(el);
  }, 480);
});
["pointerup", "pointercancel"].forEach((type) =>
  document.addEventListener(type, () => {
    clearTimeout(timer);
    if (held) timer = setTimeout(hide, 900);
  })
);
document.addEventListener(
  "click",
  (event) => {
    if (!held) return;
    held = false;
    event.preventDefault();
    event.stopPropagation();
  },
  true
);
document.addEventListener("contextmenu", (event) => held && event.preventDefault());
