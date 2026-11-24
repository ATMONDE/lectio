// Sélecteur segmenté : un groupe de boutons radio natifs (donc clavier et
// lecteurs d'écran gratuits) sous lequel glisse un curseur.
export function initSegmented(root, onChange) {
  const thumb = root.querySelector(".seg-thumb");

  function place() {
    const label = root.querySelector("input:checked")?.closest("label");
    if (!label || !thumb || !label.offsetWidth) return;
    thumb.style.transform = `translateX(${label.offsetLeft}px)`;
    thumb.style.width = `${label.offsetWidth}px`;
    // La transition n'est activée qu'après le premier placement, pour que
    // le curseur n'arrive pas en glissant depuis le bord à l'ouverture.
    requestAnimationFrame(() => thumb.classList.add("is-placed"));
  }

  root.addEventListener("change", (event) => {
    if (event.target.matches('input[type="radio"]')) {
      place();
      onChange?.(event.target.value);
    }
  });
  // Le groupe peut être masqué au départ, ou changer de largeur (libellés
  // courts sur mobile) : on replace le curseur dès que sa taille change.
  new ResizeObserver(place).observe(root);
  place();

  return {
    get value() {
      return root.querySelector("input:checked")?.value;
    },
    set(value) {
      const input = root.querySelector(`input[value="${value}"]`);
      if (!input || input.checked) return;
      input.checked = true;
      place();
    },
  };
}
