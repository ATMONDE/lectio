# Présentation d'essai : titres, puces, formes, groupe, tableau, image transparente, graphique, lien.
import io, os, sys
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.enum.text import PP_ALIGN
from pptx.enum.dml import MSO_THEME_COLOR
from pptx.util import Inches, Pt
out = sys.argv[1]
d = Presentation(); d.slide_width, d.slide_height = Inches(13.333), Inches(7.5)
def fit(slide):  # le modèle par défaut est en 4:3
    for s in slide.placeholders: s.left, s.top, s.width, s.height = int(s.left * 4 / 3), s.top, int(s.width * 4 / 3), s.height
s = d.slides.add_slide(d.slide_layouts[0]); s.shapes.title.text = "Reverberation chambers"; s.placeholders[1].text = "Measuring the field in a closed room"
s.background.fill.solid(); s.background.fill.fore_color.rgb = RGBColor(0x0B, 0x12, 0x21)
s.shapes.title.text_frame.paragraphs[0].runs[0].font.color.rgb = RGBColor(255, 255, 255); fit(s)
s = d.slides.add_slide(d.slide_layouts[1]); s.shapes.title.text = "Why use a metal room?"
t = s.placeholders[1].text_frame; t.text = "The walls reflect every wave."
for text, level in (("The field becomes uniform on average.", 0), ("A rotating stirrer changes the paths.", 1), ("The test object is lit from all sides.", 1)): p = t.add_paragraph(); p.text = text; p.level = level
p = t.add_paragraph(); r = p.add_run(); r.text = "Read "; r = p.add_run(); r.text = "the standard"; r.hyperlink.address = "https://example.org/standard"; r = p.add_run(); r.text = " first."; r.font.bold = True; fit(s)
s = d.slides.add_slide(d.slide_layouts[5]); s.shapes.title.text = "How the test works"; fit(s)
for i, (text, shape) in enumerate((("Generator", MSO_SHAPE.ROUNDED_RECTANGLE), ("Antenna", MSO_SHAPE.OVAL), ("Receiver", MSO_SHAPE.RIGHT_ARROW))):
    b = s.shapes.add_shape(shape, Inches(0.8 + 4.2 * i), Inches(2), Inches(3), Inches(1.4)); b.text_frame.text = text
    if i == 1: b.fill.solid(); b.fill.fore_color.theme_color = MSO_THEME_COLOR.ACCENT_2; b.fill.fore_color.brightness = 0.4
c = s.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(3.8), Inches(2.7), Inches(5), Inches(2.7)); c.line.width = Pt(3)
im = Image.new("RGBA", (400, 200), (0, 0, 0, 0)); ImageDraw.Draw(im).ellipse((10, 10, 390, 190), fill=(192, 32, 32, 255)); f = io.BytesIO(); im.save(f, "PNG")
bar = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0.8), Inches(4.4), Inches(4), Inches(2)); bar.fill.solid(); bar.fill.fore_color.rgb = RGBColor(0xFF, 0xE0, 0x80); s.shapes.add_picture(f, Inches(1.3), Inches(4.7), Inches(3))
g = s.shapes.add_group_shape(); a = g.shapes.add_textbox(Inches(6), Inches(4.5), Inches(5), Inches(0.6)); a.text_frame.text = "The signal is weak at first."; a.text_frame.paragraphs[0].alignment = PP_ALIGN.CENTER
b = g.shapes.add_textbox(Inches(6), Inches(5.3), Inches(5), Inches(0.6)); q = b.text_frame.paragraphs[0]
for text, up in (("Power falls as r", None), ("2", 30000), (" grows.", None)):
    r = q.add_run(); r.text = text; r.font.size = Pt(20)
    if up: r._r.get_or_add_rPr().set("baseline", str(up))
s = d.slides.add_slide(d.slide_layouts[5]); s.shapes.title.text = "Results"; fit(s)
t = s.shapes.add_table(3, 3, Inches(0.8), Inches(1.8), Inches(5.5), Inches(2)).table
for i, w in enumerate(("Frequency", "Field", "Error", "Low", "Strong", "Small", "High", "Weak", "Large")): t.cell(i // 3, i % 3).text = w
data = CategoryChartData(); data.categories = ["Spring", "Summer"]; data.add_series("Rain", (4.5, 2.123456)); s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(7), Inches(1.8), Inches(5), Inches(3), data)
s = d.slides.add_slide(d.slide_layouts[5]); s.shapes.title.text = "Hidden slide"; s._element.set("show", "0")
s = d.slides.add_slide(d.slide_layouts[5]); s.shapes.title.text = "More charts"; fit(s)
for i, kind in enumerate((XL_CHART_TYPE.LINE, XL_CHART_TYPE.PIE, XL_CHART_TYPE.BAR_CLUSTERED)):
    data = CategoryChartData(); data.categories = ["North", "South", "East", "West"]; data.add_series("Trees", (12, 30, 21, 8))
    if i != 1: data.add_series("Birds", (5, 14, -6, 25))
    s.shapes.add_chart(kind, Inches(0.5 + 4.2 * i), Inches(2), Inches(4), Inches(4), data)
s = d.slides.add_slide(d.slide_layouts[5]); s.shapes.title.text = "Turned"; fit(s)
im = Image.new("RGB", (300, 100), "#2050c0"); im.paste("#e03030", (0, 0, 100, 100)); f = io.BytesIO(); im.save(f, "PNG")
s.shapes.add_picture(f, Inches(1), Inches(3), Inches(3)).rotation = 90
b = s.shapes.add_textbox(Inches(6), Inches(2), Inches(0.8), Inches(3)); b.text_frame.text = "Height in metres"; b.text_frame._txBody.bodyPr.set("vert", "vert270")
b = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(8.5), Inches(3), Inches(3), Inches(1)); b.rotation = 30; b.text_frame.text = "Leaning label"
d.save(os.path.join(out, "cours.pptx"))
