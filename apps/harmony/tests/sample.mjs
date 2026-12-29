export function sample() {
  let data = '%PDF-1.4\n';
  const offsets = [];
  const object = text => {
    offsets.push(data.length);
    data += offsets.length + ' 0 obj\n' + text + '\nendobj\n';
  };
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>');
  for (const n of [6, 7]) object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 700] ' +
    '/Resources << /Font << /F1 5 0 R >> >> /Contents ' + n + ' 0 R >>');
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (const label of ['Inwit sample', 'Page two']) {
    const text = 'BT /F1 21 Tf 35 640 Td (' + label + ') Tj ET';
    object('<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream');
  }
  const xref = data.length;
  data += 'xref\n0 8\n0000000000 65535 f \n';
  for (const off of offsets) data += String(off).padStart(10, '0') + ' 00000 n \n';
  data += 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return 'data:application/pdf;base64,' + Buffer.from(data).toString('base64');
}
