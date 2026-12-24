"""Fabrique les PDF d'essai : tableau, cours technique, texte répété, scan."""
import os, sys, tempfile
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from PIL import Image, ImageDraw, ImageFont

out = os.path.join(tempfile.gettempdir(), "lectio-tests", "pdf")
os.makedirs(out, exist_ok=True)
styles = getSampleStyleSheet()
body = styles["BodyText"]
body.fontSize, body.leading = 11, 15
P = lambda text: Paragraph(text, body)
H = lambda text: Paragraph(text, styles["Heading1"])
def save(name, story):
    SimpleDocTemplate(os.path.join(out, name), pagesize=A4).build(story)

rows = [["Trial", "Material", "Mass", "Quality factor"], ["1", "Copper", "12 kg", "High"], ["2", "Aluminium", "8 kg", "Medium"],
        ["3", "Stainless steel", "15 kg", "Low"], ["4", "Copper foil", "2 kg", "Very high"]]
table = Table(rows, colWidths=[60, 130, 80, 130])
table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.5, colors.black), ("FONTSIZE", (0, 0), (-1, -1), 11)]))
save("tab.pdf", [
    H("Quality control of the samples"),
    P("The quality of each sample was checked twice. The copper sheet has a good quality factor at low frequency, and the quality factor falls when the sheet is wet."),
    P("This study measures a large quan-<br/>tity of samples in the laboratory, and the quality factor is given for each one below."),
    Spacer(1, 12), table, Spacer(1, 12),
    P("Aluminium is lighter than copper. The stainless steel sample was the heaviest of the four samples in this table."),
    PageBreak(), P("The second page speaks about the results. The quality factor was high for the copper foil."),
])

chamber = [
    "A reverberation chamber is a metal enclosure with a mode stirrer. The quality factor of the chamber describes the stored energy. The electric field inside the chamber is uniform when the mode stirrer turns.",
    "The quality factor depends on the wall losses and on the antenna. The wall losses increase when the skin depth is large. At low frequency the skin depth of the wall is large and the quality factor is small.",
    "The working volume of the reverberation chamber must stay far from the walls. The field uniformity inside the working volume is measured with a receiving antenna. The mode stirrer changes the electric field at each step.",
]
story = [H("Reverberation chambers")]
for _ in range(4):
    story += [P(text) for text in chamber] + [PageBreak()]
save("chambers.pdf", story)

studies = [
    "Studies serve for delight, for ornament, and for ability. Their chief use for delight is in privateness and retiring; for ornament, is in discourse; and for ability, is in the judgment and disposition of business.",
    "To spend too much time in studies is sloth; to use them too much for ornament is affectation; to make judgment wholly by their rules is the humor of a scholar. They perfect nature, and are perfected by experience.",
    "Reading maketh a full man; conference a ready man; and writing an exact man. And therefore, if a man write little, he had need have a great memory; if he confer little, he had need have a present wit.",
    "Histories make men wise; poets witty; the mathematics subtle; natural philosophy deep; moral grave; logic and rhetoric able to contend.",
]
story = [H("Of Studies")]
for _ in range(5):
    story += [P(text) for text in studies] + [PageBreak()]
save("bacon.pdf", story)

page = Image.new("RGB", (1240, 1754), "white")
draw = ImageDraw.Draw(page)
font = next((f for f in ["/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf"] if os.path.exists(f)), None)
font = ImageFont.truetype(font, 34) if font else ImageFont.load_default(34)
for i, line in enumerate(["This page was scanned with a simple machine.", "The reader can still search every word,", "because the software reads the picture first."]):
    draw.text((130, 200 + i * 60), line, fill="black", font=font)
c = canvas.Canvas(os.path.join(out, "scan.pdf"), pagesize=A4)
c.drawImage(ImageReader(page), 0, 0, *A4)
c.save()

from pypdf import PdfReader, PdfWriter
locked = PdfWriter(clone_from=PdfReader(os.path.join(out, "tab.pdf")))
locked.encrypt("sesame", algorithm="AES-128")
locked.write(os.path.join(out, "protege.pdf"))

# Article à deux colonnes, lignes très serrées
c = canvas.Canvas(os.path.join(out, "colonnes.pdf"), pagesize=A4)
from reportlab.lib.styles import ParagraphStyle
tight = ParagraphStyle("serre", fontName="Times-Roman", fontSize=10, leading=11, alignment=4)
for x, texts in ((50, chamber), (310, studies[:3])):
    y = 780
    for text in texts:
        block = Paragraph(text, tight)
        w, h = block.wrap(235, 700)
        block.drawOn(c, x, y - h)
        y -= h + 11
c.save()
print("PDF d'essai dans", out)
