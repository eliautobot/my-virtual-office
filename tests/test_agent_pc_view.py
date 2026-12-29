"""The Agent PC's built-in reader (app/agent_pc_view.py) and how a file is recognised (app/agent_pc_paths.py): documents made
here part by part, hostile ones, and the one rule about credentials both halves of the office keep."""
import io
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))

import agent_pc_paths as paths  # noqa: E402
import agent_pc_view as view  # noqa: E402

PNG = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000050001a5f645400000000049454e44ae426082")
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
REL = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{}</Relationships>'


class Reader(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="vo-pc-view-")
        self.dir = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def pack(self, name, parts):
        path = self.dir / name
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
            for part, data in parts.items():
                z.writestr(part, data)
        return path

    def show(self, path):
        head = path.read_bytes()[:65536]
        kind, _mime, language = paths.identify(path.name, head, path.stat().st_size)
        self.assertTrue(kind == "document" or language in paths.READ_TOO, (path.name, kind))
        page = view.render(str(path), language, path.name)
        self.assertTrue(page.startswith("<!doctype html>") and page.endswith("</html>"))
        self.assertNotIn("<script", page.lower())
        return page

    def test_word(self):
        body = f'''<w:document {W}><w:body><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Plan &lt;b&gt;</w:t></w:r></w:p>
          <w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>Goals</w:t></w:r></w:p>
          <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:rPr><w:i w:val="0"/></w:rPr><w:t xml:space="preserve"> not italic</w:t></w:r><w:hyperlink r:id="r1"><w:r><w:t>site</w:t></w:r></w:hyperlink><w:hyperlink r:id="r2"><w:r><w:t>evil</w:t></w:r></w:hyperlink></w:p>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>one</w:t></w:r></w:p><w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>inner</w:t></w:r></w:p>
          <w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
          <w:p><w:r><w:drawing><a:blip r:embed="r3"/></w:drawing></w:r></w:p></w:body></w:document>'''
        page = self.show(self.pack("plan.docx", {
            "word/document.xml": body, "word/media/a.png": PNG,
            "word/styles.xml": f'<w:styles {W}><w:style w:styleId="Title"><w:name w:val="Title"/></w:style><w:style w:styleId="H1"><w:name w:val="heading 1"/></w:style></w:styles>',
            "word/numbering.xml": f'<w:numbering {W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
            "word/_rels/document.xml.rels": REL.format('<Relationship Id="r1" Target="https://example.com/?a=1&amp;b=2" TargetMode="External"/><Relationship Id="r2" Target="javascript:alert(1)" TargetMode="External"/><Relationship Id="r3" Target="media/a.png"/>')}))
        for part in ("<h1>Plan &lt;b&gt;</h1>", "<h1>Goals</h1>", "<strong>Bold</strong> not italic", 'href="https://example.com/?a=1&amp;b=2"', "<ol><li>one<ul><li>inner</li></ul></li></ol>", "<table><tr><td><p>cell</p></td></tr></table>", "data:image/png;base64,"):
            self.assertIn(part, page)
        self.assertNotIn("javascript:", page)

    def test_excel(self):
        ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
        page = self.show(self.pack("money.xlsx", {
            "xl/workbook.xml": f'<workbook {ns}><sheets><sheet name="A &amp; B" sheetId="1" r:id="r1"/><sheet name="Empty" sheetId="2" r:id="r2"/></sheets></workbook>',
            "xl/_rels/workbook.xml.rels": REL.format('<Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="/xl/worksheets/sheet2.xml"/>'),
            "xl/sharedStrings.xml": f'<sst {ns}><si><t>Name</t></si><si><r><t>Two</t></r><r><t> parts</t></r></si></sst>',
            "xl/styles.xml": f'<styleSheet {ns}><numFmts><numFmt numFmtId="170" formatCode="yyyy\\-mm\\-dd"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs></styleSheet>',
            "xl/worksheets/sheet1.xml": f'<worksheet {ns}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="3"><c r="A3"><v>12.50</v></c><c r="B3" s="1"><v>45292</v></c><c r="C3" s="2"><v>45292.5</v></c><c r="D3" t="b"><v>1</v></c><c r="E3" t="inlineStr"><is><t>&lt;i&gt;</t></is></c></row></sheetData></worksheet>',
            "xl/worksheets/sheet2.xml": f'<worksheet {ns}><sheetData/></worksheet>'}))
        for part in ("<h3>A &amp; B</h3>", "<td>Name</td>", "<td>Two parts</td>", "<td class=n>12.5</td>", "<td>2024-01-01</td>", "2024-01-01 12:00", "<td>TRUE</td>", "&lt;i&gt;", "This part is empty."):
            self.assertIn(part, page)

    def test_powerpoint_and_opendocument(self):
        p = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
        shape = lambda kind, text: f'<p:sp><p:nvSpPr><p:nvPr><p:ph type="{kind}"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp>'  # noqa: E731
        page = self.show(self.pack("talk.pptx", {
            "ppt/presentation.xml": f'<p:presentation {p}><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>', "ppt/_rels/presentation.xml.rels": REL.format('<Relationship Id="r1" Target="slides/slide1.xml"/>'),
            "ppt/slides/slide1.xml": f'<p:sld {p}><p:cSld><p:spTree>{shape("body", "Point one")}{shape("title", "Hello")}</p:spTree></p:cSld></p:sld>',
            "ppt/slides/_rels/slide1.xml.rels": REL.format('<Relationship Id="n" Target="../notesSlides/notesSlide1.xml"/>'), "ppt/notesSlides/notesSlide1.xml": f'<p:notes {p}><p:cSld><p:spTree>{shape("body", "Say hi")}</p:spTree></p:cSld></p:notes>'}))
        self.assertLess(page.index("<h2>Hello</h2>"), page.index("Point one"))
        self.assertIn("Say hi", page)
        o = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"'
        page = self.show(self.pack("n.odt", {"content.xml": f'<office:document-content {o}><office:body><office:text><text:h text:outline-level="2">Head</text:h><text:p>a<text:s text:c="2"/>b<text:line-break/>c</text:p><text:list><text:list-item><text:p>x</text:p></text:list-item></text:list></office:text></office:body></office:document-content>'}))
        self.assertIn("<h2>Head</h2><p>a  b<br>c</p><ul><li><p>x</p></li></ul>", page)
        page = self.show(self.pack("n.ods", {"content.xml": f'<office:document-content {o}><office:body><office:spreadsheet><table:table table:name="S"><table:table-row><table:table-cell office:value-type="float"><text:p>4</text:p></table:table-cell><table:table-cell table:number-columns-repeated="16000"/></table:table-row><table:table-row table:number-rows-repeated="1048000"><table:table-cell/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>'}))
        self.assertIn("<h3>S</h3>", page)
        self.assertLess(len(page), 6000)

    def test_tables_notebooks_mail_archives_and_rich_text(self):
        (self.dir / "t.csv").write_text("a;b\n1;<x>\n", encoding="utf-8")
        self.assertIn("<tr><th>a</th><th>b</th></tr><tr><td class=n>1</td><td>&lt;x&gt;</td></tr>", self.show(self.dir / "t.csv"))
        (self.dir / "big.csv").write_text("n\n" + "\n".join(map(str, range(5000))), encoding="utf-8")
        self.assertIn("The rest of this file is not shown here.", self.show(self.dir / "big.csv"))
        (self.dir / "n.ipynb").write_text(json.dumps({"cells": [{"cell_type": "markdown", "source": ["# T\n", "**b** <x>"]}, {"cell_type": "code", "execution_count": 3, "source": "print(1)", "outputs": [{"text": ["1\n"]}, {"data": {"image/png": "iVBORw0K"}}, {"data": {"text/html": "<script>x</script>", "text/plain": "plain"}}]}]}), encoding="utf-8")
        page = self.show(self.dir / "n.ipynb")
        for part in ("<h1>T</h1>", "<strong>b</strong> &lt;x&gt;", "[3]", "print(1)", 'src="data:image/png;base64,iVBORw0K"', "plain"):
            self.assertIn(part, page)
        (self.dir / "m.eml").write_bytes(b"From: a@x.y\r\nTo: b@x.y\r\nSubject: =?utf-8?q?Gr=C3=BC=C3=9Fe?=\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<style>x{}</style><p>Hello<br>you &amp; me</p><script>bad()</script>")
        page = self.show(self.dir / "m.eml")
        self.assertIn("Grüße", page)
        self.assertIn("Hello\nyou &amp; me", page)
        self.assertNotIn("bad()", page)
        self.assertIn("in/x.txt", self.show(self.pack("z.zip", {"in/x.txt": "x" * 2048})))
        with tarfile.open(self.dir / "t.tar.gz", "w:gz") as tar:
            item = tarfile.TarInfo("deep/file.bin")
            item.size = 5
            tar.addfile(item, io.BytesIO(b"12345"))
        self.assertIn("deep/file.bin", self.show(self.dir / "t.tar.gz"))
        (self.dir / "r.rtf").write_bytes(b"{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello \\b World\\b0\\par caf\\'e9 \\u8364?{\\*\\hidden no}}")
        page = self.show(self.dir / "r.rtf")
        self.assertIn("<p>Hello World</p><p>café €</p>", page)
        (self.dir / "wide.txt").write_bytes("héllo".encode("utf-16"))
        self.assertIn("<pre>héllo</pre>", self.show(self.dir / "wide.txt"))

    def test_hostile_and_broken_files_are_refused_in_words(self):
        bomb = '<!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><w:document><w:body/>&b;</w:document>'
        cases = {"entity.docx": {"word/document.xml": bomb}, "none.docx": {"x.xml": "<x/>"}, "bad.docx": {"word/document.xml": "<w:document"}, "zipbomb.docx": {"word/document.xml": b"<a>" + b" " * (view.PART_MAX + 10)}}
        for name, parts in cases.items():
            with self.assertRaises(view.ViewError) as raised:
                view.render(str(self.pack(name, parts)), "word", name)
            self.assertRegex(str(raised.exception), r"^[A-Z].{10,}\.$")
        (self.dir / "cut.xlsx").write_bytes(self.pack("ok.xlsx", {"xl/workbook.xml": "<workbook/>"}).read_bytes()[:60])
        for name, language in (("cut.xlsx", "sheet"), ("cut.xlsx", "zip"), ("cut.xlsx", "tar"), ("cut.xlsx", "notebook"), ("cut.xlsx", "nothing")):
            with self.assertRaises(view.ViewError):
                view.render(str(self.dir / name), language, name)
        deep = "<x>" * 60000 + "</x>" * 60000
        with self.assertRaises(view.ViewError):
            view.render(str(self.pack("deep.docx", {"word/document.xml": f"<w:document {W}><w:body><w:p>{deep}</w:p>"})), "word", "deep.docx")

    def test_what_a_file_is(self):
        cases = [("a.py", b"print()", "code"), ("noext", b"words\n", "text"), ("noext", b"\x00\x01\x02", "file"), ("x.txt", b"\x89PNG\r\n\x1a\n\x00", "image"), ("Dockerfile", b"FROM x", "code"),
                 ("run", b"#!/bin/sh\n", "code"), ("a.weird", "ünï".encode(), "text"), ("cut", "a€".encode()[:-1] * 1, "file"), ("r.docx", b"just text", "text"), ("v.mkv", b"\x1aE\xdf\xa3\x01", "video"), ("empty", b"", "text")]
        for name, head, kind in cases:
            self.assertEqual(kind, paths.identify(name, head, len(head))[0], name)
        self.assertEqual("text", paths.identify("cut", "a€".encode()[:-1], 99)[0])

    def test_paths_of_another_computer(self):
        self.assertEqual("/a/c.txt", paths.join("/a/b", "../c.txt"))
        self.assertEqual("C:\\w\\c.txt", paths.join("C:\\w\\b", "..\\c.txt"))
        self.assertEqual("/x", paths.join("C:\\w", "/x"))
        self.assertTrue(paths.same_or_inside("C:\\Work", "c:\\work\\a.txt"))
        self.assertFalse(paths.same_or_inside("/a", "/ab/c"))
        real = self.dir / "real"
        real.mkdir()
        (real / "f").write_text("x")
        (self.dir / "link").symlink_to(real)
        self.assertTrue(paths.in_folder_here(str(real), str(self.dir / "link" / "f")))
        self.assertFalse(paths.in_folder_here(str(real), str(self.dir / "t.csv")))

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_both_halves_of_the_office_keep_one_rule_about_credentials(self):
        cases = {".env": True, "a/.env.local": True, ".env.example": False, "/h/.ssh/config": True, "C:\\Users\\e\\.aws\\credentials": True, "src/auth/login.ts": False, "tokens/list.py": False, "x.pem": True, "KEY.PEM": True,
                 "id_rsa": True, "id_rsa.pub": True, "secrets/a.txt": True, "docs/secret-santa.md": False, "credentials.json": True, "keyboard.md": False, "a.key": True, "monkey": False, "token.json": True, "tokenizer.json": False, "vo-config.json": True, "": False}
        script = f"import('{(ROOT / 'app/provider-layer/server/providers/pc-files.js').as_uri()}').then(m => {{ console.log(JSON.stringify({json.dumps(list(cases))}.map(m.isProtected))); process.exit(0); }})"
        there = json.loads(subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True, timeout=30).stdout)
        self.assertEqual(cases, dict(zip(cases, there)))
        self.assertEqual(cases, {name: paths.protected_path(name) for name in cases})


if __name__ == "__main__":
    unittest.main()
