// Liens d'un PDF dans la liseuse : la traduction déplace les mots, le lien est
// donc posé à la fin de son paragraphe, avec sa destination.
import { follow, labelOf, linksOf } from "./links.js";
import { showPage } from "./liseuse-search.js";
import { scroller } from "./liseuse-dom.js";
import { toast } from "./toast.js";
import { icon } from "./utils.js";

const MOST = 6; // par paragraphe : au-delà, c'est une page de sommaire serrée

/** Range chaque lien de la page dans le bloc de texte qui le porte. Rend les
 *  blocs, sans les numéros de page seuls que le bouton du lien répète. */
export async function attachLinks({ doc, page, viewport, blocks }) {
  const repeated = new Set();
  for (const link of await linksOf(doc, page, viewport)) {
    const { left, right, top, bottom } = link.boxes[0];
    const y = (top + bottom) / 2;
    const shared = ({ paragraph }) =>
      Math.max(
        0,
        ...(paragraph?.lines || [])
          .filter((line) => y >= line.top - line.height * 0.3 && y <= line.top + line.height * 1.4)
          .map((line) => Math.min(right, line.left + line.width) - Math.max(left, line.left))
      );
    const [block] = blocks.map((item) => ({ item, width: shared(item) })).filter(({ width }) => width > 0).sort((a, b) => b.width - a.width).map(({ item }) => item);
    if (!block) continue;
    block.links ||= [];
    if (block.links.length < MOST && !block.links.some((known) => known.url === link.url && known.page === link.page)) block.links.push(link);
    if (!link.page) continue;
    blocks.forEach((other) => {
      if (other.type !== "figure" || !other.words.length || !other.words.every(({ text }) => /^[\divxlc]+$/iu.test(text))) return;
      const middle = other.box.top + other.box.height / 2;
      if (middle > top && middle < bottom) repeated.add(other);
    });
  }
  return blocks.filter((block) => !repeated.has(block));
}

function open(own, link) {
  if (!link.page) return follow(link);
  const before = scroller.scrollTop;
  showPage(own, link.page);
  return toast(`Page ${link.page}`, { action: "Retour", onAction: () => (scroller.scrollTop = before), duration: 6000 });
}

/** Les boutons de lien d'un bloc, ou null. */
export function linkButtons(own, block) {
  if (!block.links?.length) return null;
  const row = document.createElement("span");
  row.className = "lis-links";
  block.links.forEach((link) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "lis-link";
    button.innerHTML = icon("arrow");
    button.prepend(labelOf(link));
    button.addEventListener("click", (event) => {
      event.stopPropagation(); // sans retourner le paragraphe
      open(own, link);
    });
    button.addEventListener("keydown", (event) => event.stopPropagation());
    row.append(button);
  });
  return row;
}
