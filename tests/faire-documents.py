# Documents d'essai qui ne sont pas des PDF : Word, EPUB, texte, Markdown, HTML.
import os, sys, zipfile, io
from PIL import Image
from docx import Document
from docx.shared import Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
png = io.BytesIO(); Image.new("RGB", (300, 150), "#c02020").save(png, "PNG")
d = Document()
d.add_heading("The quiet river", 0)
d.add_heading("Along the water", 1)
p = d.add_paragraph("The boat was "); p.add_run("very old").bold = True; p.add_run(", but the captain "); p.add_run("still").italic = True; p.add_run(" trusted it every morning.")
for t in ("Bring warm clothes", "Bring fresh bread"): d.add_paragraph(t, style="List Bullet")
for t in ("Open the gate", "Follow the path"): d.add_paragraph(t, style="List Number")
t = d.add_table(rows=2, cols=2)
for i, w in enumerate(("Animal", "Place", "Heron", "Reeds")): t.cell(i // 2, i % 2).text = w
d.add_picture(io.BytesIO(png.getvalue()), width=Inches(2))
c = d.add_paragraph("End of the walk"); c.alignment = WD_ALIGN_PARAGRAPH.CENTER
d.add_page_break(); d.add_heading("Return home", 1); d.add_paragraph("Река течёт медленно.")
d.save(os.path.join(out, "river.docx"))
with zipfile.ZipFile(os.path.join(out, "livre.epub"), "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("mimetype", "application/epub+zip", zipfile.ZIP_STORED)
    z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    z.writestr("OPS/book.opf", '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Old Lighthouse</dc:title></metadata><manifest><item id="b" href="text/b.xhtml" media-type="application/xhtml+xml"/><item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/><item id="i" href="img/red.png" media-type="image/png"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>')
    page = '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title><script>window.hacked=1</script></head><body>%s</body></html>'
    z.writestr("OPS/text/a.xhtml", page % '<h1>Chapter One</h1><p>The lamp was <em>never</em> dark.</p><img src="../img/red.png" onerror="window.hacked=1"/>')
    z.writestr("OPS/text/b.xhtml", page % '<h1>Chapter Two</h1><p>The keeper slept at noon.</p>')
    z.writestr("OPS/img/red.png", png.getvalue())
open(os.path.join(out, "notes.md"), "w").write("# Field notes\n\nThe fox is **quick** and [wild](https://example.org/fox).\nIt runs at night.\n\n- One nest\n- Two eggs\n\n| Bird | Count |\n|---|---|\n| Owl | 3 |\n\n```\nlet a = 1;\n```\n")
open(os.path.join(out, "lettre.txt"), "wb").write("Cher ami,\n\nL'été a été très beau cette année à la campagne.\n".encode("cp1252"))
open(os.path.join(out, "casse.docx"), "wb").write(b"PK\x03\x04 pas une archive")
# Vrais fichiers enregistrés par LibreOffice, et un RTF à la manière de Word (vieux codages, lien, note)
import shutil
for name in ("river.odt", "river.rtf"): shutil.copy(os.path.join(os.path.dirname(os.path.abspath(__file__)), "exemples", name), out)
open(os.path.join(out, "word.rtf"), "wb").write(rb"""{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0\fnil Times;}{\f1\fnil\fcharset204 Times;}}{\*\generator Rien a lire;}{\info{\title Secret}}
{\header En-tete}\pard\outlinelevel0\b Notes\b0\par
\pard The caf\'e9 is \u8220?open\u8221? and {\b very} calm{\footnote\pard\plain {\super 1} Only in summer.}. {\v hidden words}See {\field{\*\fldinst{HYPERLINK "https://example.org/fox"}}{\fldrslt{the page}}}.\par
{\f1 \'d0\'e5\'ea\'e0}\par
{\pntext\f0 1.\tab}First step\par
\trowd\cellx1000\cellx2000\intbl Bird\cell Count\cell\row\trowd\intbl Owl\cell Three\cell\row
\pard The end.\par}""")
