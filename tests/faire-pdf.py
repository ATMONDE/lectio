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

# Mises en page variées : notes, listes, encadrés, sommaire, lettre, bibliographie
from reportlab.lib.styles import ParagraphStyle as S
c = canvas.Canvas(os.path.join(out, "varie.pdf"), pagesize=A4)
def put(t, x, top, w, **k):
    st = S("s", **{"fontName": "Times-Roman", "fontSize": 11, "leading": 14, **k}); p = Paragraph(t, st); _, h = p.wrap(w, 800); p.drawOn(c, x, top - h); return top - h
# p1 : article
c.setFont("Times-Italic", 9); c.drawString(60, 810, "Journal of Applied Heat, vol. 12"); c.drawRightString(535, 810, "17")
y = put("Heat transfer in thin walls", 60, 780, 475, fontName="Times-Bold", fontSize=18, leading=22) - 10
y = put("The wall of a furnace loses heat in three ways.<super size=7>1</super> Most of the energy leaves by radiation, as shown in earlier work [4, 7]. The rest leaves by conduction (see Section 3).", 60, y, 475, alignment=4) - 10
for t in ["The temperature of the inner wall must stay constant.", "The thickness of the wall is measured at five points, and the smallest value is kept for the rest of the calculation.", "The air outside the furnace is dry."]:
    c.setFont("Times-Roman", 11); c.drawString(70, y - 11, "\u2022"); y = put(t, 85, y, 440) - 4
y -= 6
for i, t in enumerate(["Switch off the power supply.", "Wait ten minutes before you open the door.", "Remove the sample with the metal tongs."], 1):
    c.setFont("Times-Roman", 11); c.drawString(70, y - 11, f"{i}."); y = put(t, 88, y, 440) - 4
y -= 8
c.setFillColor(colors.HexColor("#1f4e79")); c.rect(60, y - 60, 475, 58, fill=1, stroke=0); c.setFillColor(colors.black)
put("<b>Warning.</b> Never touch the outer wall while the furnace is running. The surface can reach a temperature of 300 °C in a few minutes.", 72, y - 12, 450, textColor=colors.white); y -= 74
c.setFillColor(colors.HexColor("#fff2cc")); c.rect(60, y - 44, 475, 42, fill=1, stroke=0); c.setFillColor(colors.black)
put("Remember: the heat flux depends on the difference between the two temperatures, not on their sum.", 72, y - 8, 450, textColor=colors.HexColor("#7f3f00")); y -= 58
c.setStrokeColor(colors.black); c.rect(180, y - 90, 220, 88); c.line(190, y - 80, 390, y - 20); c.setFont("Helvetica", 8); c.drawString(300, y - 40, "inner wall"); c.drawString(195, y - 60, "outer wall"); y -= 98
y = put("<b>Figure 2.</b> <i>Temperature across the wall after one hour of heating.</i>", 60, y, 475, fontSize=9, leading=11, alignment=1) - 14
y = put("The results are given in Table 1. The heat flux is almost constant after one hour, which confirms the model.", 60, y, 475, alignment=4)
c.line(60, 92, 200, 92)
put("<super size=6>1</super> A fourth way exists when the furnace is open, but it is not studied here.", 60, 88, 475, fontSize=8, leading=10)
c.showPage()
# p2 : lettre / sommaire / citation
c.setFont("Times-Bold", 16); c.drawString(60, 780, "Contents")
y = 750; c.setFont("Times-Roman", 11)
for t, n in [("1  Introduction", 3), ("2  Materials and methods", 8), ("2.1  Preparation of the samples", 9), ("3  Results and discussion", 21), ("References", 34)]:
    c.drawString(60, y, t); w = c.stringWidth(t, "Times-Roman", 11); c.drawString(64 + w, y, "." * int((455 - w) / 2.75)); c.drawRightString(535, y, str(n)); y -= 18
y = put("\u201cA good experiment is worth more than a hundred opinions.\u201d", 110, y - 10, 370, fontName="Times-Italic", fontSize=13, leading=17, alignment=1) - 16
y = put("Dear Mrs. Baker,<br/><br/>Thank you for your letter of 3 March 2021. Please find enclosed the two reports you asked for. The first one is a summary; the second one gives all the details.<br/><br/>Yours sincerely,", 60, y, 475) - 18
c.setFont("Times-Roman", 11)
for a, b in [("Name:", "John Baker"), ("Date of birth:", "12 May 1980"), ("Address:", "12 King Street, London"), ("Phone number:", "+44 20 7946 0958")]:
    c.setFont("Times-Bold", 11); c.drawString(60, y, a); c.setFont("Times-Roman", 11); c.drawString(170, y, b); y -= 16
y = put("Definition 3 (steady state)", 60, y - 8, 475, fontName="Times-Bold") - 2
y = put("A system is in a steady state if none of its quantities change with time. In other words, the derivative of each quantity is zero.", 80, y, 455, fontName="Times-Italic") - 10
y = put("[1] J. Smith and A. Jones, \u201cHeat in walls\u201d, Journal of Heat, vol. 3, pp. 12\u201319, 1998.<br/>[2] M. Brown, Introduction to Physics, Oxford University Press, 2004.", 60, y, 475, fontSize=9, leading=12)
c.showPage()
# p3 : autres formes de sommaire, listes serrées
c.setFont("Times-Roman", 11)
c.drawString(60, 780, "Heat and energy" + "." * 90 + "12")
c.drawString(60, 760, "Cold water"); x = 130
while x < 500: c.drawString(x, 760, "."); x += 7
c.drawRightString(535, 760, "48")
y = 720
for t in ["\u2022 The door is closed.", "\u2022 The window is open.", "\u2022 The light is on."]: c.drawString(60, y, t); y -= 13
y -= 20
for t in ["1. Open the box.", "2. Read the book.", "3. Close the door."]: c.drawString(60, y, t); y -= 13
y -= 20
y = put("The <i>quality factor</i> of the chamber depends on the <b>wall losses</b> and on the antenna. This value is never negative, and <i>it must be measured</i> before each test.", 60, y, 475) - 10
put("We waited..... and then the door opened. The angle is 45\u00b0 and the temperature is 20 \u00b0C.", 60, y, 475)
c.save()
# Livre sans signets : le sommaire se déduit des titres
c = canvas.Canvas(os.path.join(out, "livre.pdf"), pagesize=A4)
for chapter, parts in [("Chapter 1: The long road to the northern sea", ["The harbour", "The ship"]), ("Chapter 2: Winter", ["The storm", "The island"])]:
    for i, part in enumerate(parts):
        c.setFont("Times-Bold", 14); c.drawString(60, 815, "The Traveller"); y = 780
        if not i: y = put(chapter, 60, y, 300, fontName="Times-Bold", fontSize=22, leading=26) - 14
        y = put(part, 60, y, 475, fontName="Times-Bold", fontSize=15, leading=18) - 8
        put("The men worked all day and slept little. The wind came from the north, and the sea was grey. " * 5, 60, y, 475); c.setFont("Times-Roman", 9); c.drawCentredString(297, 40, str(c.getPageNumber())); c.showPage()
c.save()
# Liens et signets
c = canvas.Canvas(os.path.join(out, "liens.pdf"), pagesize=A4)
c.setFont("Times-Bold", 16); c.drawString(60, 780, "Contents"); c.setFont("Times-Roman", 12)
for i, (t, key) in enumerate([("The water cycle", "a"), ("The four seasons", "b")]):
    y = 740 - 22 * i; c.drawString(60, y, t); c.drawRightString(500, y, str(i + 2)); c.linkRect("", key, (58, y - 4, 502, y + 12), Border="[0 0 0]")
c.drawString(60, 640, "Read the documentation before you start."); w = c.stringWidth("Read the ", "Times-Roman", 12)
c.linkURL("https://example.org/doc%20one?a=(1)", (60 + w, 636, 60 + w + c.stringWidth("documentation", "Times-Roman", 12), 652), relative=0)
c.drawString(60, 610, "Our address is https://www.example.com/help today.")
c.setFillColor(colors.HexColor("#1f4e79")); c.rect(60, 500, 80, 60, fill=1); c.setFillColor(colors.black)
c.linkURL("mailto:someone@example.org", (60, 500, 140, 560), relative=0)
c.showPage()
for key, t, body in [("a", "The water cycle", "Water rises from the sea and falls as rain."), ("b", "The four seasons", "Winter is cold and summer is warm.")]:
    c.bookmarkPage(key); c.addOutlineEntry(t, key, 0); c.setFont("Times-Bold", 16); c.drawString(60, 780, t); c.setFont("Times-Roman", 12); c.drawString(60, 750, body)
    if key == "a": c.bookmarkPage("a1"); c.addOutlineEntry("Rain and snow", "a1", 1)
    c.showPage()
c.save()
# Photos : page mal éclairée (ombre), page couchée (rotation notée dans le fichier), affiche sombre
import math
images = os.path.join(os.path.dirname(out), "images"); os.makedirs(images, exist_ok=True)
def photo(name, lines, turned=False, poster=False):
    img = Image.new("RGB", (1500, 2000), "#20304a" if poster else "white"); d = ImageDraw.Draw(img)
    for i, line in enumerate(lines): d.text((120, 260 + i * 90), line, fill="white" if poster else "#222", font=font.font_variant(size=52) if hasattr(font, "font_variant") else font)
    if not poster:
        shade = Image.new("L", (75, 100)); shade.putdata([int(225 - 130 * (x / 75) * (0.5 + 0.5 * y / 100)) for y in range(100) for x in range(75)])
        img = Image.composite(img, Image.new("RGB", img.size, "black"), shade.resize(img.size, Image.BICUBIC))
    exif = Image.Exif()
    if turned: img = img.rotate(90, expand=True); exif[0x0112] = 6
    img.save(os.path.join(images, name), quality=88, exif=exif)
photo("IMG_2041.jpg", ["The river is long and quiet.", "Many birds live near the water.", "The children play on the bridge."])
photo("IMG_2042.jpg", ["The market opens in the morning.", "People buy fresh bread there."], turned=True)
photo("Affiche concert.png", ["Music in the park"], poster=True)
# Page posée sur une table sombre, photographiée de biais ; page penchée qui remplit la photo
paper = Image.new("RGB", (1000, 1400), "#f1efe8"); d = ImageDraw.Draw(paper); big = font.font_variant(size=44)
for i, line in enumerate(["The garden was full of light.", "An old man watered the roses.", "His dog slept under the table.", "Nobody spoke for a long time.", "Then the rain came at last."] * 2): d.text((90, 150 + i * 110), line, fill="#222", font=big)
def solve(to, frm):
    import numpy as np
    m = []
    for (x, y), (u, v) in zip(to, frm): m += [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
    return np.linalg.solve(np.array(m, float), np.array(frm, float).reshape(8))
quad = [(330, 230), (1270, 330), (1390, 1770), (150, 1650)]
mask = Image.new("L", paper.size, 255); k = solve(quad, [(0, 0), (1000, 0), (1000, 1400), (0, 1400)])
desk = Image.new("RGB", (1500, 2000), "#4a3524")
desk.paste(paper.transform(desk.size, Image.PERSPECTIVE, k, Image.BICUBIC), (0, 0), mask.transform(desk.size, Image.PERSPECTIVE, k, Image.BICUBIC))
desk.save(os.path.join(images, "IMG_2050.jpg"), quality=88)
paper.rotate(-5, Image.BICUBIC, fillcolor="#f1efe8").save(os.path.join(images, "IMG_2051.jpg"), quality=88)
# Page scannée avec titre, sous-titre, intertitre et paragraphes : le bruit change, le découpage non
import random
random.seed(7)
def scan_page(name):
    page = Image.new("L", (1240, 1754), 238); d = ImageDraw.Draw(page); y = 150
    serif = "/usr/share/fonts/truetype/liberation/LiberationSerif-%s.ttf"
    face = lambda style, size: ImageFont.truetype(serif % style, size) if os.path.exists(serif % style) else font.font_variant(size=size)
    for style, size, lead, after, lines in [
        ("Bold", 54, 64, 12, ["How forests make rain"]), ("Italic", 30, 40, 34, ["A short introduction for students"]),
        ("Regular", 31, 44, 23, ["A tree does not keep all the water it drinks. Most of it leaves", "through the leaves and returns to the air as vapour. A large", "tree can release several hundred litres in a single day."]),
        ("Bold", 35, 45, 12, ["From the leaf to the cloud"]),
        ("Regular", 31, 44, 23, ["This vapour rises, cools and forms clouds. The wind then", "carries the clouds further inland, where the rain falls again.", "The same water can fall several times."]),
        ("Regular", 31, 44, 23, ["When a forest is cut down, this cycle becomes weaker. The", "soil dries faster, and some regions receive less rain."])]:
        for line in lines: d.text((140, y), line, fill=62, font=face(style, size)); y += lead
        y += after
    dots = page.load()
    for _ in range(260000):
        x, y = random.randrange(1240), random.randrange(1754); dots[x, y] = max(0, min(255, dots[x, y] + random.randint(-16, 16)))
    page.convert("RGB").save(os.path.join(out, name), resolution=150)
scan_page("scan-structure.pdf")
print("PDF d'essai dans", out)
