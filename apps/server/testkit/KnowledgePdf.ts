// Chinese text using a predefined CMap, preceded by a blank page. No embedded ToUnicode map.
export function textPdf(hex: string, ...remaining: string[]) {
  const streams = [hex, ...remaining].map((page) => {
    const size = Math.min(14, 2000 / Math.max(1, page.length));
    return `BT /F1 ${size} Tf 50 400 Td <${page}> Tj ET`;
  });
  const pages = ["3 0 R", ...streams.map((_, i) => `${4 + i} 0 R`)];
  const font = 4 + streams.length * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.join(" ")}] /MediaBox [0 0 612 792] >>`,
    "<< /Type /Page /Parent 2 0 R >>",
    ...streams.map(
      (_, i) =>
        `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${4 + streams.length + i} 0 R >>`,
    ),
    ...streams.map((stream) => `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`),
    `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${font + 1} 0 R] >>`,
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((obj, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return (
    pdf +
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF`
  );
}
