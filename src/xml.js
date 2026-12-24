// Petits outils pour lire le XML des documents (Word, LibreOffice, PowerPoint).
export const kids = (node, name) => (node ? [...node.children].filter((child) => child.localName === name) : []);
export const kid = (node, ...path) => path.reduce((at, name) => kids(at, name)[0], node);
export const attr = (node, name) => (node ? ([...node.attributes].find((a) => a.localName === name)?.value ?? null) : null);

/** Racine d'un fichier XML de l'archive, ou null s'il manque ou s'il est abîmé. */
export async function xmlRoot(files, name) {
  const blob = files.get(name);
  const doc = blob && new DOMParser().parseFromString(await blob.text(), "application/xml");
  return doc && !doc.querySelector("parsererror") ? doc.documentElement : null;
}

/** Erreur dont le message s'adresse au lecteur. */
export const friendly = (message, cause) => Object.assign(new Error(message, { cause }), { friendly: true });
