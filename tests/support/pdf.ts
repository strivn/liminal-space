const PAGE_WIDTH = 612; // US Letter, in points
const PAGE_HEIGHT = 792;
const FONT_SIZE = 10;

type PdfLine = { x: number; y: number; text: string };

function pdfString(text: string): string {
	if (!/^[\x20-\x7e]*$/.test(text)) {
		throw new Error(
			`makePdf writes printable ASCII only, got ${JSON.stringify(text)}`,
		);
	}
	const escaped = text
		.replace(/\\/g, "\\\\")
		.replace(/\(/g, "\\(")
		.replace(/\)/g, "\\)");
	return `(${escaped})`;
}

function pageContent(lines: PdfLine[]): string {
	const parts = ["BT", `/F1 ${FONT_SIZE} Tf`];
	for (const line of lines) {
		parts.push(`1 0 0 1 ${line.x} ${line.y} Tm`);
		parts.push(`${pdfString(line.text)} Tj`);
	}
	parts.push("ET");
	return parts.join("\n");
}

function makePdf(pages: PdfLine[][]): Buffer {
	// Catalog, tree, font, pages
	const objects: string[] = [];
	const pageRefs: string[] = [];
	for (let i = 0; i < pages.length; i++) {
		pageRefs.push(`${4 + 2 * i} 0 R`);
	}
	objects.push("<< /Type /Catalog /Pages 2 0 R >>");
	objects.push(
		"<< /Type /Pages /Kids [" +
			pageRefs.join(" ") +
			"] /Count " +
			pages.length +
			" >>",
	);
	objects.push(
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
	);
	for (let i = 0; i < pages.length; i++) {
		const contentNumber = 5 + 2 * i;
		const page = pages[i];
		if (page === undefined) {
			throw new Error(`no page ${i + 1}`);
		}
		const content = pageContent(page);
		objects.push(
			"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " +
				PAGE_WIDTH +
				" " +
				PAGE_HEIGHT +
				"]" +
				" /Resources << /Font << /F1 3 0 R >> >> /Contents " +
				contentNumber +
				" 0 R >>",
		);
		objects.push(
			"<< /Length " +
				content.length +
				" >>\nstream\n" +
				content +
				"\nendstream",
		);
	}

	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [];
	for (let i = 0; i < objects.length; i++) {
		offsets.push(pdf.length);
		pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
	}

	const xrefStart = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n`;
	pdf += "0000000000 65535 f \n";
	for (const offset of offsets) {
		pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
	pdf += `startxref\n${xrefStart}\n%%EOF\n`;
	return Buffer.from(pdf, "latin1");
}

function twoPagePdf(id: string): Buffer {
	return makePdf([
		[{ x: 72, y: 720, text: `Page one of ${id}` }],
		[{ x: 72, y: 720, text: `Page two of ${id}` }],
	]);
}

export { twoPagePdf };
