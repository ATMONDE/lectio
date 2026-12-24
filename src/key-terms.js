// Termes clés du document : le vocabulaire qui revient le plus (mots et
// groupes de deux mots), avec la traduction que Lectio en donne. On relit
// la liste AVANT de tout traduire, et on corrige d'un geste ce qui ne
// convient pas à son domaine — chaque correction va au glossaire et
// s'applique ensuite partout (bulle, « Tout traduire », export PDF).
import { dom } from "./dom.js";
import { state } from "./state.js";
import { LANGUAGES, loadEngine, friendlyTranslationError } from "./translate.js";
import { translateProtected, isProtectedWord } from "./protect.js";
import { lookupTerm, removeTerm, allGlossary, glossaryReady } from "./glossary.js";
import { openGlossaryDialog } from "./glossary-ui.js";
import { escapeHtml, icon } from "./utils.js";
import { toast } from "./toast.js";

const MAX_PAGES = 80;
const MAX_TERMS = 24;

// Mots outils : jamais des « termes ». (Listes volontairement larges pour
// l'anglais et le français, les langues les plus lues ici.)
const STOP = {
  en: "the of and to in is that it for was on are with as be by this have from not but they which or an at we you he she his her its their our your has had were been being will would can could should may might must shall do does did done than then there here when where what who whom whose why how all any both each few more most other some such no nor only own same so too very just also into over under after before between through during above below up down out off again further once about against because until while if else these those am i me my mine us them itself themselves one two three first second new use used using however thus therefore figure table page see shown show given let get make made per via e.g i.e etc vs",
  fr: "le la les de des du et est un une que qui dans pour pas sur au aux avec ce cet cette ces il elle ils elles sont par ne se plus ou où mais donc or ni car on nous vous je tu son sa ses leur leurs notre nos votre vos mon ma mes ton ta tes être avoir été était sera ont avait fait faire peut peuvent doit doivent entre vers chez sous sans après avant pendant depuis comme si alors ainsi aussi très bien tout tous toute toutes autre autres même mêmes cela ceci celui celle ceux dont lors lorsque quand quel quelle quels quelles ici là non oui en y à d l s n c j m t qu figure tableau page voir exemple cas deux trois première premier",
  es: "el la los las de del y que en un una es por con para no se al lo como más su pero sus le ya o este esta estos estas ese esa eso entre cuando muy sin sobre también me hasta hay donde quien desde todo todos toda todas nos durante uno dos ni contra otros otras otro otra fue son ser han sido está están puede pueden si porque cada qué cual cuales figura tabla página",
  de: "der die das und ist nicht den dem des ein eine einen einem einer eines zu mit sich auf für von im auch es sie wird werden wurde wurden sind war hat haben kann können als an bei nach aus wie oder aber wenn so dass daß nur noch über unter durch um zum zur am ins vom dieser diese dieses diesem diesen man wir ihr er ich du sein seine ihre ihren mehr sehr hier dort dann also sowie bzw abbildung tabelle seite",
  it: "il lo la i gli le un uno una di del dello della dei degli delle a al allo alla ai agli alle da dal dalla in nel nella nei nelle su sul sulla con per tra fra e ed o ma che non si è sono era come più anche se questo questa questi queste quello quella ha hanno essere può possono molto tutto tutti tutta tutte suo sua loro ci cui dove quando figura tabella pagina",
  nl: "de het een en van is dat niet op te zijn voor met die er ook als maar om bij aan in door uit naar over tot of dan nog wel deze dit zijn haar hun wij we je u ik hij zij ze was werd worden wordt kan kunnen heeft hebben meer zeer hier daar dus figuur tabel pagina",
  ru: "и в во не на что с со по как это он она оно они из но к у за так же от о об для мы вы я ты его её их или а бы ли до при под над без то все всё был была были быть есть этот эта эти тот та те который которая которые также если когда где рис табл стр",
};
const stopSets = Object.fromEntries(Object.entries(STOP).map(([lang, list]) => [lang, new Set(list.split(" "))]));

/** Tout le texte du document (texte natif ; pages scannées déjà lues). */
async function documentText(doc, onProgress) {
  const pages = Math.min(doc.numPages, MAX_PAGES);
  let text = "";
  for (let num = 1; num <= pages; num += 1) {
    const page = await doc.getPage(num);
    const content = await page.getTextContent();
    let pageText = content.items.map((item) => item.str + (item.hasEOL ? "\n" : " ")).join("");
    if (!pageText.trim()) {
      pageText = (state.pageState.get(num)?.paragraphs || []).map((p) => p.text).join("\n");
    }
    text += `${pageText}\n`;
    page.cleanup?.();
    onProgress?.(num / pages);
    if (num % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { text, pages };
}

/**
 * Termes les plus fréquents : groupes de deux mots pleins qui se suivent
 * (« skin depth », « quality factor ») et mots seuls qui ne sont pas déjà
 * portés par un groupe. Retourne [{ term, count }].
 */
export function extractTerms(text, lang, pages = 1) {
  const stops = stopSets[lang] || new Set();
  const single = new Map(); // clé → { count, forms: Map(forme → n) }
  const pair = new Map();
  const bump = (map, key, form) => {
    const entry = map.get(key) || { count: 0, forms: new Map() };
    entry.count += 1;
    entry.forms.set(form, (entry.forms.get(form) || 0) + 1);
    map.set(key, entry);
  };
  // Toute ponctuation ferme un groupe : un terme ne l'enjambe pas.
  for (const segment of text.split(/[^\p{L}\p{N}\s'’-]+|\n+/u)) {
    const words = segment.match(/\p{L}[\p{L}'’-]*/gu) || [];
    let previous = null;
    for (const raw of words) {
      const word = raw.replace(/^['’-]+|['’-]+$/gu, "").replace(/^(?:[ldjmnstc]|qu)['’]/iu, "");
      const key = word.toLocaleLowerCase();
      const full = word.length >= 3 && !stops.has(key) && !isProtectedWord(word);
      if (!full) {
        previous = null;
        continue;
      }
      bump(single, key, word);
      if (previous) bump(pair, `${previous.key} ${key}`, `${previous.word} ${word}`);
      previous = { key, word };
    }
  }

  const minCount = pages >= 3 ? 3 : 2;
  const display = (entry) => {
    // Forme la plus fréquente ; en minuscules sauf sigle ou nom propre constant.
    const [form] = [...entry.forms.entries()].sort((a, b) => b[1] - a[1])[0];
    const always = [...entry.forms.keys()].every((f) => /^\p{Lu}/u.test(f));
    return always || /\p{Lu}{2,}/u.test(form) ? form : form.toLocaleLowerCase();
  };

  // Un groupe n'est un « terme » que si ses deux mots vont vraiment
  // ensemble (« skin depth »), pas s'ils se croisent par hasard dans des
  // phrases (« studies serve ») : on compare sa fréquence à celle de ses mots.
  const cohesive = (key, count) => {
    const [a, b] = key.split(" ");
    return count / Math.sqrt((single.get(a)?.count || count) * (single.get(b)?.count || count)) >= 0.6;
  };
  const pairs = [...pair.entries()].filter(([key, e]) => e.count >= minCount && cohesive(key, e.count)).map(([key, e]) => ({ key, term: display(e), count: e.count, pair: true }));
  const singles = [...single.entries()]
    .filter(([, e]) => e.count >= minCount)
    // Un mot presque toujours pris dans un même groupe est déjà représenté.
    .filter(([key, e]) => !pairs.some((p) => p.key.split(" ").includes(key) && p.count >= e.count * 0.6))
    .map(([key, e]) => ({ key, term: display(e), count: e.count, pair: false }));

  const score = (t) => t.count * (t.pair ? 1.7 : 1) * Math.min(1, t.term.length / 6);
  return [...pairs, ...singles]
    .sort((a, b) => score(b) - score(a))
    .slice(0, MAX_TERMS)
    .map(({ term, count }) => ({ term, count }));
}

// ─── Fenêtre ───────────────────────────────────────────────────────────

const dialog = document.getElementById("terms-dialog");
const listEl = document.getElementById("terms-list");
const statusEl = document.getElementById("terms-status");
const summaryEl = document.getElementById("terms-summary");
let session = 0;

function glossaryEntry(term, from, to) {
  const key = term.toLocaleLowerCase();
  return allGlossary().find((e) => e.from === from && e.to === to && e.src.toLocaleLowerCase() === key) || null;
}

function renderRow(row, item, from, to) {
  const entry = glossaryEntry(item.term, from, to);
  const fixed = entry ? lookupTerm(item.term, from, to) : null;
  const shown = fixed ?? item.translation;
  row.className = `term-row${entry ? " is-fixed" : ""}`;
  row.innerHTML = `
    <span class="term-src" lang="${from}">${escapeHtml(item.term)} <small>×${item.count}</small></span>
    <span class="term-tgt" lang="${to}">${shown == null ? '<span class="term-wait">…</span>' : escapeHtml(shown)}${entry ? ' <small class="term-badge">glossaire</small>' : ""}</span>
    <span class="term-actions">
      ${entry ? `<button type="button" class="mini-btn" data-action="undo" aria-label="Revenir à la traduction de Lectio pour « ${escapeHtml(item.term)} »" title="Retirer du glossaire">${icon("close")}</button>` : ""}
      <button type="button" class="btn btn-outline btn-small" data-action="fix" ${shown == null ? "disabled" : ""}>Corriger</button>
    </span>`;
  row.querySelector('[data-action="fix"]').addEventListener("click", () =>
    openGlossaryDialog({ src: item.term, tgt: entry ? entry.tgt : item.translation || "", onSave: () => renderRow(row, item, from, to) })
  );
  row.querySelector('[data-action="undo"]')?.addEventListener("click", async () => {
    removeTerm(entry.id);
    if (!item.translation) {
      // Terme déjà fixé à l'ouverture : la traduction du moteur n'est pas encore connue.
      item.translation = null;
      renderRow(row, item, from, to);
      item.translation = (await translateProtected(item.term, from, to).catch(() => "")) || "";
    }
    renderRow(row, item, from, to);
  });
}

/** Ouvre la fenêtre des termes clés du document affiché. */
export async function openKeyTerms() {
  const doc = state.pdfDoc;
  if (!doc) {
    toast("Ouvre d'abord un document.");
    return;
  }
  const from = dom.sourceLangSelect.value;
  const to = dom.targetLangSelect.value;
  if (from === to) {
    toast("Choisis deux langues différentes.", { isError: true });
    return;
  }
  const id = (session += 1);
  const alive = () => id === session && dialog.open && doc === state.pdfDoc;
  summaryEl.textContent = `${LANGUAGES[from].label} → ${LANGUAGES[to].label}`;
  listEl.textContent = "";
  statusEl.hidden = false;
  statusEl.textContent = "Lecture du document…";
  dialog.showModal();

  try {
    await glossaryReady;
    const { text, pages } = await documentText(doc, (p) => {
      if (alive()) statusEl.textContent = `Lecture du document… ${Math.round(p * 100)} %`;
    });
    if (!alive()) return;
    const terms = extractTerms(text, from, pages);
    if (!terms.length) {
      statusEl.textContent = text.trim()
        ? "Pas assez de vocabulaire répété pour dégager des termes clés (document court)."
        : "Aucun texte lisible pour l'instant : sur un document scanné, parcours d'abord quelques pages pour que Lectio les lise.";
      return;
    }

    const rows = terms.map((item) => {
      const row = document.createElement("li");
      renderRow(row, item, from, to);
      listEl.appendChild(row);
      return row;
    });
    summaryEl.textContent = `${LANGUAGES[from].label} → ${LANGUAGES[to].label} · ${terms.length} termes${doc.numPages > pages ? ` (sur les ${pages} premières pages)` : ""}`;

    const onEngineNeeded = async () => {
      await loadEngine(from, to, (p) => {
        if (alive()) statusEl.textContent = `Préparation du traducteur… ${Math.round(p)} %`;
      });
      if (alive()) statusEl.textContent = "Traduction des termes…";
    };
    statusEl.textContent = "Traduction des termes…";
    for (let i = 0; i < terms.length; i += 1) {
      if (!alive()) return;
      // Traduction « du moteur », sans le glossaire : c'est elle qu'on juge.
      terms[i].translation = glossaryEntry(terms[i].term, from, to)
        ? null
        : await translateProtected(terms[i].term, from, to, { onEngineNeeded });
      if (terms[i].translation == null) terms[i].translation = "";
      renderRow(rows[i], terms[i], from, to);
    }
    if (alive()) statusEl.hidden = true;
  } catch (err) {
    console.error("Termes clés indisponibles :", err);
    if (alive()) statusEl.textContent = friendlyTranslationError(err);
  }
}

dialog.addEventListener("close", () => {
  session += 1;
  if (document.activeElement === document.body) dom.settingsBtn.focus({ preventScroll: true });
});
