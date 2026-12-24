// Téléphone : les outils passent en bas, sous le pouce, et le choix « mot,
// phrase… » rejoint les langues dans la fenêtre « Traduction ». Ce sont les
// mêmes éléments, déplacés : rien n'existe en double.
const phone = window.matchMedia("(max-width: 720px)");
const $ = (id) => document.getElementById(id);

const PLACES = [
  { element: $("tools"), phone: $("tools-dock"), wide: $("tools-top") },
  { element: $("hover-mode"), phone: $("modes-popover"), wide: $("modes-dock") },
];

function place() {
  PLACES.forEach(({ element, phone: small, wide }) => (phone.matches ? small : wide).append(element));
}
phone.addEventListener("change", place);
place();
