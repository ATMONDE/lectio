// Liens d'un PDF : renvois internes (sommaire, « voir p. 12 ») et adresses.
// À la souris, un clic suit le lien (le survol traduit déjà). Au doigt,
// toucher traduit toujours : le lien s'ouvre depuis la bulle.
import { state } from "./state.js";
import { toast } from "./toast.js";
import { getPageState, goToPage } from "./pdf-viewer.js";

const SAFE = /^(?:https?:\/\/|mailto:)/iu;
const PLAIN = /^[(<[]*((?:https?:\/\/|www\.)[^\s<>()[\]]+?\.[^\s<>()[\]]*?)[.,;:)\]>]*$/iu;

export async function destinationPage(doc, dest) {
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit)) return null;
    const ref = explicit[0];
    if (typeof ref === "number") return ref + 1;
    return (await doc.getPageIndex(ref)) + 1;
  } catch {
    return null;
  }
}

/** Liens d'une page : { boxes: [{ left, top, right, bottom }], url | page }. */
export async function linksOf(doc, page, viewport) {
  const annotations = await page.getAnnotations({ intent: "display" }).catch(() => []);
  const links = await Promise.all(
    annotations
      .filter((a) => a.subtype === "Link" && a.rect)
      .map(async (a) => {
        const url = SAFE.test(a.url || "") ? a.url : null;
        const target = url || !a.dest ? null : await destinationPage(doc, a.dest);
        const areas = a.quadPoints?.length
          ? a.quadPoints.map((q) => [Math.min(...q.map((p) => p.x)), Math.min(...q.map((p) => p.y)), Math.max(...q.map((p) => p.x)), Math.max(...q.map((p) => p.y))])
          : [a.rect];
        const boxes = areas.map((area) => {
          const [x0, y0, x1, y1] = viewport.convertToViewportRectangle(area);
          return { left: Math.min(x0, x1), top: Math.min(y0, y1), right: Math.max(x0, x1), bottom: Math.max(y0, y1) };
        });
        return { boxes, url, page: target };
      })
  );
  return links.filter((link) => link.url || link.page);
}

/** Pose les liens sur une page affichée. */
export async function markLinks({ doc, page, num, viewport, layer, isStale }) {
  const links = await linksOf(doc, page, viewport);
  if (!links.length || isStale()) return;
  getPageState(num).links = links;
  const words = [...layer.querySelectorAll(".text-block")].map((el) => ({ el, x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2 }));
  links.forEach((link, i) => {
    let found = false;
    words.forEach(({ el, x, y }) => {
      if (!link.boxes.some((b) => x >= b.left && x <= b.right && y >= b.top - 2 && y <= b.bottom + 2)) return;
      el.dataset.link = String(i);
      found = true;
    });
    if (!found) layer.append(...link.boxes.map((box) => hotspot(link, box)));
  });
}

// Lien posé sur une image : rien à traduire dessous, il s'ouvre directement.
function hotspot(link, box) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "page-link";
  el.title = labelOf(link);
  el.setAttribute("aria-label", labelOf(link));
  Object.assign(el.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.right - box.left}px`, height: `${box.bottom - box.top}px` });
  el.addEventListener("click", () => follow(link));
  return el;
}

/** Lien porté par un mot de la page, ou null. */
export function linkOf(span) {
  if (!span?.classList?.contains("text-block")) return null;
  const num = Number(span.closest(".page-wrapper")?.dataset.pageNum);
  const link = span.dataset.link && state.pageState.get(num)?.links?.[Number(span.dataset.link)];
  if (link) return link;
  const [, plain] = PLAIN.exec((span.textContent || "").trim()) || [];
  return plain ? { url: SAFE.test(plain) ? plain : `https://${plain}` } : null;
}

export function labelOf(link) {
  if (link.page) return `Page ${link.page}`;
  if (/^mailto:/iu.test(link.url)) return link.url.slice(7).split("?")[0];
  try {
    return new URL(link.url).hostname.replace(/^www\./u, "");
  } catch {
    return "Lien";
  }
}

export function follow(link) {
  if (!link.page) {
    window.open(link.url, "_blank", "noopener,noreferrer");
    return;
  }
  const from = state.currentPage;
  goToPage(link.page);
  if (from !== link.page) toast(`Page ${link.page}`, { action: "Retour", onAction: () => goToPage(from), duration: 6000 });
}

let finger = false;
document.addEventListener("pointerdown", (event) => (finger = event.pointerType !== "mouse"), true);
document.addEventListener(
  "click",
  (event) => {
    const span = event.target.closest?.(".text-block");
    if (!span || event.detail === 0 || !window.getSelection()?.isCollapsed) return;
    const link = linkOf(span);
    // Au doigt, un numéro (« [4] », page d'un sommaire) n'a rien à traduire.
    if (!link || (finger && /\p{L}/u.test(span.textContent))) return;
    event.preventDefault();
    event.stopPropagation();
    follow(link);
  },
  true
);
