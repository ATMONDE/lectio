// La liseuse lit à voix haute, phrase par phrase.
import { listenBtn, scroller } from "./liseuse-dom.js";
import { session, mode, anchorBlock, prepare, showStatus } from "./liseuse.js";
import { scrollMode } from "./fx.js";
import { plainText } from "./protect.js";
import { LANGUAGES } from "./translate.js";

// ─── Lecture à voix haute ──────────────────────────────────────────────
// Phrase par phrase, dans la langue affichée, en suivant le texte des yeux.
// Les voix sont celles de l'appareil : rien n'est envoyé.

const SPEECH_LANG = { en: "en-US", fr: "fr-FR", es: "es-ES", de: "de-DE", it: "it-IT", nl: "nl-NL", ru: "ru-RU" };
let speaking = null; // { stop }
listenBtn.hidden = !("speechSynthesis" in window);

export function stopListening() {
  if (!speaking) return;
  speaking.stopped = true;
  speaking = null;
  window.speechSynthesis.cancel();
  scroller.querySelectorAll(".is-spoken").forEach((el) => el.classList.remove("is-spoken"));
  listenBtn.setAttribute("aria-pressed", "false");
  listenBtn.querySelector("use").setAttribute("href", "#i-speak");
}

function speak(text, lang) {
  return new Promise((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = SPEECH_LANG[lang] || lang;
    const voice = window.speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(lang));
    if (voice) utterance.voice = voice;
    utterance.onend = resolve;
    utterance.onerror = (event) => (event.error === "canceled" || event.error === "interrupted" ? resolve() : reject(Object.assign(new Error(event.error), { voiceless: /unavailable/.test(event.error) })));
    window.speechSynthesis.speak(utterance);
  });
}

// Morceaux courts : certains navigateurs coupent une lecture trop longue.
function speechParts(text) {
  const sentences = text.match(/[^.!?…]+[.!?…]*\s*/gu) || [text];
  const parts = [];
  sentences.forEach((sentence) => {
    const last = parts[parts.length - 1];
    if (last && last.length + sentence.length < 180) parts[parts.length - 1] += sentence;
    else parts.push(sentence);
  });
  return parts.map((part) => part.trim()).filter((part) => /[\p{L}\p{N}]/u.test(part));
}

async function startListening() {
  const own = session;
  const run = { stopped: false };
  speaking = run;
  listenBtn.setAttribute("aria-pressed", "true");
  listenBtn.querySelector("use").setAttribute("href", "#i-stop");
  const useTranslation = mode !== "original" && own.from !== own.to;
  const lang = useTranslation ? own.to : own.from;
  const alive = () => !run.stopped && own === session;
  let first = anchorBlock()?.el;
  try {
    for (let num = own.page || 1; num <= own.doc.numPages; num += 1) {
      const sheet = own.pages.get(num);
      prepare(num);
      if (num < own.doc.numPages) prepare(num + 1);
      while (alive() && !(sheet.state === "ready" && (!useTranslation || sheet.translated))) await new Promise((r) => setTimeout(r, 150));
      for (const block of sheet.blocks) {
        if (!alive()) return;
        if (first && block.el !== first) continue;
        first = null;
        if (block.type !== "text") continue;
        const text = useTranslation ? block.translation : block.paragraph.text;
        block.el.classList.add("is-spoken");
        const rect = block.el.getBoundingClientRect();
        const frame = scroller.getBoundingClientRect();
        if (rect.top < frame.top + 20 || rect.bottom > frame.bottom - 90) {
          scroller.scrollBy({ top: rect.top - frame.top - frame.height * 0.25, behavior: scrollMode() });
        }
        for (const part of speechParts(plainText(text || "", block.paragraph))) {
          if (!alive()) return;
          await speak(part, lang);
        }
        block.el.classList.remove("is-spoken");
      }
      first = null;
    }
    if (alive()) stopListening();
  } catch (err) {
    if (!alive()) return;
    console.warn("Lecture à voix haute interrompue :", err);
    stopListening();
    showStatus(err.voiceless ? `Aucune voix ${LANGUAGES[lang]?.label.toLowerCase() || ""} disponible sur cet appareil.` : "La lecture s'est arrêtée. Réessaie.", true);
  }
}
listenBtn.addEventListener("click", () => (speaking ? stopListening() : startListening()));
