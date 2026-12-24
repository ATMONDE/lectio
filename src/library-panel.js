// « Mes documents » dans le tiroir (touche B). L'accueil (home.js) montre la
// même liste.
import { dom } from "./dom.js";
import { state } from "./state.js";
import { listDocuments, deleteDocument } from "./db.js";
import { forgetDocument } from "./memory.js";
import { confirmDialog, prettyTitle } from "./utils.js";
import { documentRow } from "./document-list.js";
import { toast } from "./toast.js";
// Dépendances circulaires volontaires (utilisées seulement dans des fonctions).
import { openDocumentFromLibrary, closeDocument } from "./pdf-viewer.js";
import { closeSidePanel } from "./side-panel.js";
import { renderDocuments } from "./home.js";

/** Supprime un document (après confirmation) et rafraîchit ce qui l'affiche. */
export async function confirmAndDeleteDocument(doc) {
  const confirmed = await confirmDialog({
    title: "Supprimer ce document ?",
    text: `« ${prettyTitle(doc.title)} » et les passages de son carnet seront supprimés de cet appareil. Le fichier d'origine n'est pas touché.`,
    okLabel: "Supprimer",
  });
  if (!confirmed) return false;

  await deleteDocument(doc.id);
  if (state.currentDocumentId === doc.id) await closeDocument();
  forgetDocument(doc.id); // ses traductions et son texte reconnu aussi
  toast("Document supprimé de Lectio");
  renderDocuments();
  return true;
}

export async function renderLibraryPanel() {
  const docs = await listDocuments();
  dom.sidePanelBody.textContent = "";

  if (!docs.length) {
    dom.sidePanelBody.innerHTML = '<p class="panel-empty">Aucun document pour le moment.</p>';
    return;
  }

  docs.forEach((doc) => {
    const current = doc.id === state.currentDocumentId;
    dom.sidePanelBody.appendChild(
      documentRow(doc, {
        current,
        onOpen: async () => {
          closeSidePanel();
          if (!current) await openDocumentFromLibrary(doc.id);
        },
        onDelete: async () => {
          if (await confirmAndDeleteDocument(doc)) renderLibraryPanel();
        },
      })
    );
  });
}
