// D'un résultat de recherche au suivant, sans rouvrir la liste : ‹ 3 / 12 ›.
// La même barre sert à la page et à la liseuse.
import { icon, announce } from "./utils.js";

/** `show(hit)` montre un résultat ; `onClose` efface ce qui était marqué. */
export function createHitNav(parent, { show, onClose }) {
  const bar = document.createElement("div");
  bar.className = "hit-nav";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Résultats de la recherche");
  bar.hidden = true;
  bar.innerHTML = `
    <button type="button" class="btn btn-icon" data-step="-1" aria-label="Résultat précédent" title="Résultat précédent (Maj + F3)">${icon("left")}</button>
    <span class="hit-nav-count"></span>
    <button type="button" class="btn btn-icon" data-step="1" aria-label="Résultat suivant" title="Résultat suivant (F3)">${icon("right")}</button>
    <button type="button" class="btn btn-icon" data-close aria-label="Fermer les résultats" title="Fermer (Échap)">${icon("close")}</button>`;
  parent.appendChild(bar);
  const countEl = bar.querySelector(".hit-nav-count");
  const steps = [...bar.querySelectorAll("[data-step]")];
  let hits = []; // la liste de la recherche en cours : elle peut encore grandir
  let index = 0;

  const refresh = () => {
    countEl.textContent = `${index + 1} / ${hits.length}`;
    steps.forEach((button) => (button.disabled = hits.length < 2));
  };
  const nav = {
    get isOpen() {
      return !bar.hidden;
    },
    start(list, at) {
      hits = list;
      index = at;
      bar.hidden = false;
      refresh();
      show(hits[index]);
    },
    /** La recherche a trouvé d'autres résultats. */
    grow(list) {
      if (nav.isOpen && list === hits) refresh();
    },
    step(by) {
      if (!nav.isOpen || hits.length < 2) return;
      index = (index + by + hits.length) % hits.length;
      refresh();
      announce(`Résultat ${index + 1} sur ${hits.length}, page ${hits[index].num}`);
      show(hits[index]);
    },
    close() {
      if (bar.hidden) return false;
      bar.hidden = true;
      hits = [];
      onClose();
      return true;
    },
    /** F3, Ctrl+G (Maj : en arrière). Retourne vrai si la touche a servi. */
    key(event) {
      const next = event.key === "F3" || ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "g");
      if (!next || !nav.isOpen) return false;
      event.preventDefault();
      nav.step(event.shiftKey ? -1 : 1);
      return true;
    },
  };
  steps.forEach((button) => button.addEventListener("click", () => nav.step(Number(button.dataset.step))));
  bar.querySelector("[data-close]").addEventListener("click", () => nav.close());
  return nav;
}
