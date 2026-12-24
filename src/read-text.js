// Texte simple et Markdown → blocs à composer (voir convert.js).

/** Octets → texte : UTF-8, UTF-16 (avec marque) ou, à défaut, Windows. */
export async function textOf(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const MARKER = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(?=\S)/u;

// **gras**, *italique*, `code`, [texte](adresse)
function inline(text) {
  const runs = [];
  const re = /(\*\*|__)(?=\S)(.+?)(?<=\S)\1|(?<![\p{L}\p{N}*_])([*_])(?=\S)(.+?)(?<=\S)\3(?![\p{L}\p{N}*_])|`([^`]+)`|!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)|<(https?:[^>\s]+)>/gsu;
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) runs.push({ text: text.slice(at, m.index) });
    if (m[2]) runs.push(...inline(m[2]).map((run) => ({ ...run, bold: true })));
    else if (m[4]) runs.push(...inline(m[4]).map((run) => ({ ...run, italic: true })));
    else if (m[5]) runs.push({ text: m[5], code: true });
    else {
      const url = m[8] || m[7];
      runs.push({ text: m[8] || m[6] || url, url: /^(?:https?:|mailto:)/iu.test(url) ? url : undefined });
    }
    at = m.index + m[0].length;
  }
  if (at < text.length) runs.push({ text: text.slice(at) });
  return runs.map((run) => ({ ...run, text: run.text.replace(/\\([\\`*_{}[\]()#+.!>-])/gu, "$1") }));
}

export async function readText(file, markdown) {
  const source = (await textOf(file)).replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n").replace(/[\u0000-\u0008\u000b\u000e-\u001f]/gu, "");
  const lines = source.split("\n");
  // Texte replié à la main (lignes de 60 à 90 signes) : les lignes d'un même
  // paragraphe sont recollées. Sinon, chaque ligne est un paragraphe.
  const filled = lines.filter((line) => line.trim()).map((line) => line.length);
  const longest = filled.reduce((a, b) => Math.max(a, b), 0);
  const wrapped = markdown || (longest <= 100 && filled.filter((n) => n > 45).length > filled.length * 0.45);
  const read = markdown ? inline : (text) => [{ text }];
  const blocks = [];
  let open = null; // paragraphe en cours : { type, kind, marker, level, text }
  const close = () => {
    if (open) blocks.push({ type: "text", kind: open.kind, marker: open.marker, level: open.level, runs: read(open.text) });
    open = null;
  };
  let title = "";
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].replace(/\s+$/u, "");
    if (line.includes("\f")) {
      close();
      blocks.push({ type: "break" });
    }
    const text = line.replace(/\f/gu, "").trim();
    if (!text) {
      close();
      continue;
    }
    if (markdown) {
      const fence = /^\s*(```+|~~~+)/u.exec(line)?.[1];
      if (fence) {
        close();
        const code = [];
        while (++i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i]);
        blocks.push({ type: "text", kind: "code", runs: [{ text: code.join("\n"), code: true }] });
        continue;
      }
      const heading = /^(#{1,6})\s+(.*?)\s*#*$/u.exec(text);
      const under = !heading && !open && /^(=+|-{3,})$/u.exec((lines[i + 1] || "").trim());
      if (heading || under) {
        close();
        const level = heading ? heading[1].length : under[1][0] === "=" ? 1 : 2;
        const words = heading ? heading[2] : text;
        title ||= level === 1 ? inline(words).map((run) => run.text).join("") : "";
        blocks.push({ type: "text", kind: `h${Math.min(3, level)}`, runs: inline(words) });
        if (under) i += 1;
        continue;
      }
      if (/^(?:[-*_]\s*){3,}$/u.test(text)) {
        close();
        blocks.push({ type: "rule" });
        continue;
      }
      if (/^\|.*\|$/u.test(text) && /^\|?[\s:|-]+\|?$/u.test((lines[i + 1] || "x").trim())) {
        close();
        const rows = [];
        for (; i < lines.length && /^\s*\|/u.test(lines[i]); i += 1) {
          if (/^[\s:|-]+$/u.test(lines[i])) continue;
          rows.push(lines[i].trim().replace(/^\||\|$/gu, "").split(/(?<!\\)\|/u).map((cell) => inline(cell.trim()).map((run) => ({ ...run, bold: run.bold || !rows.length }))));
        }
        i -= 1;
        blocks.push({ type: "table", rows });
        continue;
      }
      if (text.startsWith(">")) {
        const quote = text.replace(/^>\s?/u, "");
        if (open?.kind === "quote") open.text += ` ${quote}`;
        else {
          close();
          open = { kind: "quote", text: quote };
        }
        continue;
      }
    }
    const marker = MARKER.exec(line);
    if (marker) {
      close();
      open = { kind: "body", marker: /\d/u.test(marker[2]) ? marker[2] : "•", level: Math.min(3, Math.floor(marker[1].replace(/\t/gu, "  ").length / 2)), text: line.slice(marker[0].length) };
      continue;
    }
    if (open && wrapped) open.text += ` ${text}`;
    else {
      close();
      open = { kind: "body", text };
    }
    if (!wrapped) close();
  }
  close();
  return { title, blocks };
}
