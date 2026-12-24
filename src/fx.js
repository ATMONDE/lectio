// Animations : fine couche au-dessus de Motion (vendor/motion.js, chargé
// comme script classique → window.Motion). Deux garanties :
//  1. si Motion n'a pas pu se charger, l'interface reste parfaitement
//     utilisable (les éléments apparaissent simplement sans animation) ;
//  2. « réduire les animations » (réglage du système) est respecté.

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const motion = () => window.Motion;

export function prefersReducedMotion() {
  return reducedMotion.matches;
}

/** Défilement piloté par le code : immédiat si les animations sont réduites
 *  (la règle CSS seule n'arrête pas `behavior: "smooth"`). */
export function scrollMode() {
  return reducedMotion.matches ? "auto" : "smooth";
}

/** Ressort par défaut de Lectio : vif, presque sans rebond. */
export function spring(stiffness = 460, damping = 34) {
  return { type: "spring", stiffness, damping };
}

/** Anime un ou plusieurs éléments. Retourne toujours une promesse. */
export function animate(target, keyframes, options = {}) {
  if (!target || prefersReducedMotion() || !motion()?.animate) return Promise.resolve();
  try {
    const controls = motion().animate(target, keyframes, options);
    return Promise.resolve(controls).catch(() => {});
  } catch (err) {
    console.warn("Animation ignorée :", err);
    return Promise.resolve();
  }
}

export function stagger(step = 0.05, options) {
  return motion()?.stagger ? motion().stagger(step, options) : 0;
}

/** Apparition « posée sur le papier » : légère montée + fondu. */
export function rise(target, options = {}) {
  return animate(target, { opacity: [0, 1], y: [14, 0] }, { duration: 0.55, ease: [0.2, 0.8, 0.2, 1], ...options });
}
