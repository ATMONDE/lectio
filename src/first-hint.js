// Au tout premier document : le geste à connaître, dit une seule fois.
import { toast } from "./toast.js";

const KEY = "lectio:hint-seen";
let dismiss = null;

export function showFirstHint() {
  try {
    if (localStorage.getItem(KEY)) return;
    localStorage.setItem(KEY, "1");
  } catch {
    return; // sans stockage, le conseil reviendrait à chaque document
  }
  const touch = window.matchMedia("(hover: none)").matches;
  dismiss = toast(`${touch ? "Touche" : "Clique sur"} un mot pour voir sa traduction.`, { duration: 7000 });
}

/** De retour à l'accueil : le conseil n'a plus d'objet. */
export function hideFirstHint() {
  dismiss?.();
  dismiss = null;
}
