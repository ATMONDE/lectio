// Web Worker du moteur de traduction : les modèles calculent ici, hors du
// fil principal, pour que le défilement et les animations ne se figent
// jamais pendant une traduction. Protocole : voir translate.js.
import { loadRoute, translateRoute } from "./translate-core.js";

// File d'attente maison : un seul calcul à la fois. Les demandes d'un même
// « canal » (ex. le survol) se remplacent — inutile de traduire un mot que
// le curseur a déjà quitté — et passent devant le travail de fond
// (traduction du document entier).
const queue = [];
let busy = false;

self.addEventListener("message", (event) => {
  const job = event.data;
  if (job.channel) {
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i].channel === job.channel) {
        self.postMessage({ id: queue[i].id, type: "superseded" });
        queue.splice(i, 1);
      }
    }
    queue.unshift(job);
  } else {
    queue.push(job);
  }
  pump();
});

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      if (job.type === "load") {
        await loadRoute(job.route, (progress) => self.postMessage({ id: job.id, type: "progress", progress }));
        self.postMessage({ id: job.id, type: "done" });
      } else {
        const text = await translateRoute(job.text, job.route);
        self.postMessage({ id: job.id, type: "done", text });
      }
    } catch (err) {
      self.postMessage({ id: job.id, type: "error", message: err?.message || String(err) });
    }
  }
  busy = false;
}
