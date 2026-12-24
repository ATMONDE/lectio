// Révision : les passages gardés dans le carnet deviennent des cartes à
// retourner, revues à intervalles croissants (méthode de Leitner).
//
// Chaque carte a une « boîte » (0 à 5). « Je savais » la fait monter d'une
// boîte et l'éloigne dans le temps (1, 3, 7, 16, 35 jours) ; « À revoir » la
// ramène à la première boîte et la représente dans la même séance. Tout est
// enregistré avec le passage lui-même, sur l'appareil.
import { listAllHighlights, addHighlight, listDocuments } from "./db.js";
import { LANGUAGES } from "./translate.js";
import { animate, spring } from "./fx.js";
import { toast } from "./toast.js";

const DAY = 86_400_000;
const STEPS_DAYS = [0, 1, 3, 7, 16, 35];
const SESSION_SIZE = 20;

const dialog = document.getElementById("review-dialog");
const card = document.getElementById("review-card");
const frontEl = document.getElementById("review-front");
const backEl = document.getElementById("review-back");
const noteEl = document.getElementById("review-note");
const originEl = document.getElementById("review-origin");
const progressEl = document.getElementById("review-progress");
const barEl = document.getElementById("review-bar");
const revealBtn = document.getElementById("review-reveal");
const answerRow = document.getElementById("review-answers");
const stage = document.getElementById("review-stage");
const doneEl = document.getElementById("review-done");
const doneText = document.getElementById("review-done-text");
const moreBtn = document.getElementById("review-more");
const speakBtn = document.getElementById("review-speak");

let queue = [];
let total = 0;
let known = 0;
let again = 0;
let current = null;
let titles = new Map();
let onClose = null;

const isDue = (h, now = Date.now()) => !h.due || h.due <= now;

/** Nombre de cartes à revoir aujourd'hui (pour les boutons d'entrée). */
export async function countDue() {
  try {
    const all = await listAllHighlights();
    return { due: all.filter((h) => isDue(h)).length, total: all.length };
  } catch {
    return { due: 0, total: 0 };
  }
}

/** Ouvre une séance. `everything` : réviser même ce qui n'est pas encore dû. */
export async function openReview({ everything = false, after = null } = {}) {
  onClose = after;
  const [all, docs] = await Promise.all([listAllHighlights(), listDocuments().catch(() => [])]);
  titles = new Map(docs.map((doc) => [doc.id, doc.title || doc.name || ""]));
  const pool = (everything ? all : all.filter((h) => isDue(h)))
    // Les plus en retard d'abord ; à égalité, les plus récemment gardées.
    .sort((a, b) => (a.due || 0) - (b.due || 0) || (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, SESSION_SIZE);

  if (!all.length) {
    toast("Ton carnet est vide : garde d'abord quelques passages depuis la bulle de traduction.");
    return;
  }
  queue = pool;
  total = pool.length;
  known = 0;
  again = 0;
  if (!dialog.open) dialog.showModal();
  if (!pool.length) {
    finish(all);
    return;
  }
  stage.hidden = false;
  doneEl.hidden = true;
  next();
}

function next() {
  current = queue.shift() || null;
  if (!current) {
    listAllHighlights().then(finish);
    return;
  }
  const done = total - queue.length - 1;
  progressEl.textContent = `${Math.min(done + 1, total)} / ${total}`;
  barEl.style.width = `${(done / total) * 100}%`;
  frontEl.textContent = current.sourceText;
  frontEl.lang = current.sourceLang || "";
  backEl.textContent = current.translatedText;
  backEl.lang = current.targetLang || "";
  noteEl.textContent = current.note || "";
  noteEl.hidden = !current.note;
  const title = titles.get(current.documentId);
  const langs = LANGUAGES[current.sourceLang] && LANGUAGES[current.targetLang] ? `${LANGUAGES[current.sourceLang].label} → ${LANGUAGES[current.targetLang].label}` : "";
  originEl.textContent = [title, current.page ? `p. ${current.page}` : "", langs].filter(Boolean).join(" · ");
  // Texte long : corps plus petit, pour tenir sur la carte.
  card.dataset.size = current.sourceText.length > 160 ? "long" : current.sourceText.length > 60 ? "medium" : "short";
  card.classList.remove("is-revealed");
  revealBtn.hidden = false;
  answerRow.hidden = true;
  speakBtn.hidden = !("speechSynthesis" in window);
  animate(card, { opacity: [0, 1], y: [14, 0], scale: [0.98, 1] }, spring(420, 30));
  revealBtn.focus({ preventScroll: true });
}

function reveal() {
  if (!current || card.classList.contains("is-revealed")) return;
  card.classList.add("is-revealed");
  revealBtn.hidden = true;
  answerRow.hidden = false;
  animate(backEl, { opacity: [0, 1], y: [8, 0] }, { duration: 0.25 });
  answerRow.querySelector('[data-answer="good"]').focus({ preventScroll: true });
}

async function answer(good) {
  if (!current) return;
  const item = current;
  current = null;
  const now = Date.now();
  if (good) {
    item.box = Math.min(STEPS_DAYS.length - 1, (item.box || 0) + 1);
    item.due = now + STEPS_DAYS[item.box] * DAY;
    known += 1;
  } else {
    item.box = 0;
    item.due = now;
    again += 1;
    queue.push(item); // représentée à la fin de la séance
    total += 1;
  }
  item.reviewedAt = now;
  try {
    await addHighlight(item);
  } catch (err) {
    console.warn("Révision non enregistrée :", err);
  }
  await animate(card, { opacity: 0, x: good ? 40 : -40, rotate: good ? 3 : -3 }, { duration: 0.18 });
  card.style.transform = "";
  next();
}

function finish(all) {
  stage.hidden = true;
  doneEl.hidden = false;
  barEl.style.width = "100%";
  const now = Date.now();
  const upcoming = all.filter((h) => h.due && h.due > now).sort((a, b) => a.due - b.due)[0];
  const stillDue = all.filter((h) => isDue(h, now)).length;
  let text;
  if (total === 0) {
    text = "Rien à revoir aujourd'hui : tout est à jour.";
  } else {
    const cards = known + again > 0 ? known : 0;
    text = `Séance terminée — ${cards} carte${cards > 1 ? "s" : ""} sue${cards > 1 ? "s" : ""}${again ? `, ${again} à retravailler` : ""}.`;
  }
  if (stillDue > 0) text += ` Il en reste ${stillDue} à revoir.`;
  else if (upcoming) {
    const days = Math.max(1, Math.round((upcoming.due - now) / DAY));
    text += ` Prochaine carte ${days <= 1 ? "demain" : `dans ${days} jours`}.`;
  }
  doneText.textContent = text;
  moreBtn.textContent = stillDue > 0 ? "Continuer" : "Réviser quand même";
  moreBtn.dataset.everything = stillDue > 0 ? "" : "1";
  moreBtn.hidden = !all.length;
  doneEl.querySelector('form button').focus({ preventScroll: true });
  animate(doneEl, { opacity: [0, 1], y: [10, 0] }, { duration: 0.3 });
}

revealBtn.addEventListener("click", reveal);
card.addEventListener("click", (event) => {
  if (!event.target.closest("button")) reveal();
});
answerRow.addEventListener("click", (event) => {
  const button = event.target.closest("[data-answer]");
  if (button) answer(button.dataset.answer === "good");
});
moreBtn.addEventListener("click", () => openReview({ everything: Boolean(moreBtn.dataset.everything), after: onClose }));
speakBtn.addEventListener("click", () => {
  if (!current || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(current.sourceText);
  utterance.lang = current.sourceLang || "";
  window.speechSynthesis.speak(utterance);
});
dialog.addEventListener("keydown", (event) => {
  if (stage.hidden || event.target.closest("button") && (event.key === "Enter" || event.key === " ")) return;
  if (event.key === " " || event.key === "Enter") {
    event.preventDefault();
    reveal();
  } else if (card.classList.contains("is-revealed") && (event.key === "1" || event.key === "ArrowLeft")) answer(false);
  else if (card.classList.contains("is-revealed") && (event.key === "2" || event.key === "ArrowRight")) answer(true);
});
// Le bouton d'origine était dans un tiroir refermé depuis : on revient au
// bouton qui ouvre ce tiroir.
function restoreFocus() {
  const home = document.getElementById("review-home-btn");
  const target = document.body.dataset.view === "home" ? home : document.getElementById("highlights-btn");
  if (document.activeElement === document.body && target?.offsetParent) target.focus({ preventScroll: true });
}
dialog.addEventListener("close", () => {
  window.speechSynthesis?.cancel();
  current = null;
  onClose?.();
  restoreFocus();
});
