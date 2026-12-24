// Petits messages éphémères (« Copié », « Document supprimé — Annuler »…).
import { animate, spring } from "./fx.js";

const container = document.getElementById("toasts");

export function toast(message, { action, onAction, duration = 3200, isError = false } = {}) {
  const el = document.createElement("div");
  el.className = "toast";
  el.classList.toggle("toast-error", isError);
  const text = document.createElement("span");
  text.textContent = message;
  el.appendChild(text);

  let timer = null;
  const dismiss = async () => {
    clearTimeout(timer);
    await animate(el, { opacity: 0, y: 8 }, { duration: 0.16 });
    el.remove();
  };

  if (action) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = action;
    btn.addEventListener("click", () => {
      onAction?.();
      dismiss();
    });
    el.appendChild(btn);
  }

  container.appendChild(el);
  animate(el, { opacity: [0, 1], y: [16, 0], scale: [0.96, 1] }, spring(520, 32));
  timer = setTimeout(dismiss, isError || action ? Math.max(duration, 6000) : duration);
  return dismiss;
}
