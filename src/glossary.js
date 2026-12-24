// Glossaire personnel : « ce terme se traduit TOUJOURS ainsi ».
//
// Le moteur choisit parfois un mot juste en général mais faux dans un
// domaine (« skin depth » → « profondeur cutanée » au lieu de « épaisseur
// de peau » en électromagnétisme). Le glossaire fixe la traduction d'un
// terme pour une paire de langues : partout où il apparaît, il est mis de
// côté avant la traduction (comme une formule, voir protect.js) puis remplacé
// par la traduction choisie. Il s'applique à la bulle, à « Tout traduire » et
// à l'export PDF. Stocké sur l'appareil ; importable et exportable en CSV
// (pour le partager avec une classe ou une équipe).

import { getSetting, saveSetting } from "./db.js";
import { csvCell } from "./utils.js";

const KEY = "glossary";
let entries = []; // { id, from, to, src, tgt }
let revision = 0;
const listeners = new Set();

export const glossaryReady = getSetting(KEY, [])
  .then((saved) => {
    if (Array.isArray(saved)) entries = saved.filter((e) => e && e.src && e.tgt && e.from && e.to);
    revision += 1;
  })
  .catch(() => {});

function persist() {
  revision += 1;
  saveSetting(KEY, entries).catch((err) => console.warn("Glossaire non enregistré :", err));
  listeners.forEach((fn) => fn());
}

/** Prévenu à chaque changement (pour retraduire les pages affichées). */
export function onGlossaryChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function glossaryRevision() {
  return revision;
}

const clean = (text) => String(text || "").replace(/\s+/gu, " ").trim();
const fold = (text) => clean(text).toLocaleLowerCase();

// Article écrit devant la traduction (« la chambre », « le savoir-faire »,
// « l'épaisseur », « une antenne ») : il donne le genre du terme, pour
// accorder les articles autour de lui ; il n'est pas répété dans la phrase.
const ARTICLES = {
  fr: [
    [/^(?:le|un)\s+/iu, "m"],
    [/^(?:la|une)\s+/iu, "f"],
    [/^l['’]\s*/iu, null],
  ],
  es: [
    [/^(?:el|un|los|unos)\s+/iu, "m"],
    [/^(?:la|una|las|unas)\s+/iu, "f"],
  ],
  it: [
    [/^(?:il|lo|un|uno|gli|i)\s+/iu, "m"],
    [/^(?:la|una|le)\s+/iu, "f"],
    [/^(?:l|un)['’]\s*/iu, null],
  ],
  en: [[/^(?:the|an?)\s+/iu, null]],
};

/** Traduction fixée, sans son article, et genre connu ("m", "f") ou null. */
export function termForm(tgt, to) {
  for (const [re, gender] of ARTICLES[to] || []) {
    if (re.test(tgt) && tgt.replace(re, "").trim()) return { value: tgt.replace(re, "").trim(), gender };
  }
  return { value: tgt, gender: null };
}

export function glossaryFor(from, to) {
  return entries.filter((e) => e.from === from && e.to === to);
}

export function allGlossary() {
  return [...entries];
}

/** Ajoute (ou remplace) la traduction d'un terme pour une paire. */
export function setTerm(from, to, src, tgt) {
  src = clean(src);
  tgt = clean(tgt);
  if (!src || !tgt || from === to) return null;
  const existing = entries.find((e) => e.from === from && e.to === to && fold(e.src) === fold(src));
  if (existing) existing.tgt = tgt;
  else entries.push({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, from, to, src, tgt });
  persist();
  return existing || entries[entries.length - 1];
}

export function removeTerm(id) {
  const before = entries.length;
  entries = entries.filter((e) => e.id !== id);
  if (entries.length !== before) persist();
}

/** Traduction fixée pour exactement ce texte (mot ou groupe touché). */
export function lookupTerm(text, from, to) {
  const key = fold(text).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (!key) return null;
  const hit = glossaryFor(from, to).find((e) => fold(e.src) === key);
  return hit ? termForm(hit.tgt, to).value : null;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Occurrences des termes du glossaire dans `text` : [{ a, b, value }],
 * sans chevauchement, les termes les plus longs d'abord (« skin depth »
 * avant « depth »). Insensible à la casse ; la majuscule d'origine est
 * reportée sur la traduction.
 */
export function glossaryMatches(text, from, to) {
  const terms = glossaryFor(from, to).sort((x, y) => y.src.length - x.src.length);
  if (!terms.length || !text) return [];
  const taken = [];
  const free = (a, b) => taken.every((r) => b <= r.a || a >= r.b);
  for (const term of terms) {
    const pattern = escapeRegExp(term.src).replace(/\s+/gu, "\\s+");
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, "giu");
    let m;
    while ((m = re.exec(text))) {
      const a = m.index;
      const b = a + m[0].length;
      if (!free(a, b)) continue;
      const capital = /^\p{Lu}/u.test(m[0]) && !/^\p{Lu}/u.test(term.src);
      const form = termForm(term.tgt, to);
      const value = capital ? form.value[0].toLocaleUpperCase() + form.value.slice(1) : form.value;
      taken.push({ a, b, value, raw: form.value, gender: form.gender });
    }
  }
  return taken.sort((x, y) => x.a - y.a);
}

// ─── CSV (partage) ─────────────────────────────────────────────────────
// Colonnes : langue source, langue cible, terme, traduction.

export function glossaryCsv() {
  const rows = [["source", "cible", "terme", "traduction"], ...entries.map((e) => [e.from, e.to, e.src, e.tgt])];
  return rows.map((row) => row.map(csvCell).join(",")).join("\n");
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const sep = (text.split("\n")[0].match(/;/g) || []).length > (text.split("\n")[0].match(/,/g) || []).length ? ";" : ",";
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Importe un CSV ; retourne le nombre de termes ajoutés ou mis à jour. */
export function importGlossaryCsv(text, knownLangs) {
  let count = 0;
  for (const [from, to, src, tgt] of parseCsv(text.replace(/^﻿/u, ""))) {
    const f = clean(from).toLowerCase();
    const t = clean(to).toLowerCase();
    if (!knownLangs.includes(f) || !knownLangs.includes(t) || !clean(src) || !clean(tgt)) continue;
    const existing = entries.find((e) => e.from === f && e.to === t && fold(e.src) === fold(src));
    if (existing) existing.tgt = clean(tgt);
    else entries.push({ id: `${Date.now().toString(36)}${count}${Math.random().toString(36).slice(2, 5)}`, from: f, to: t, src: clean(src), tgt: clean(tgt) });
    count += 1;
  }
  if (count) persist();
  return count;
}
