const limit = 24000;
function parseXml(data: Uint8Array) {
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(data);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('不支持外部实体。');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('文档 XML 无效。');
  return doc;
}
async function office(file: File, word: boolean) {
  const { unzipSync } = await import('fflate');
  let expanded = 0,
    entries = 0;
  const parts = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter(e) {
      if (++entries > 2000) throw Error('文档结构过于复杂。');
      if (
        !(word ? e.name === 'word/document.xml' : /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(e.name))
      )
        return false;
      if ((expanded += e.originalSize) > 8_000_000) throw Error('解压后的文档内容过大。');
      return true;
    },
  });
  if (word) {
    if (!parts['word/document.xml']) throw Error('未找到 Word 正文。');
    return Array.from(parseXml(parts['word/document.xml']).getElementsByTagNameNS('*', 'p'), (p) =>
      Array.from(p.getElementsByTagNameNS('*', 't'), (t) => t.textContent).join(''),
    ).join('\n');
  }
  const strings = parts['xl/sharedStrings.xml']
    ? Array.from(parseXml(parts['xl/sharedStrings.xml']).querySelectorAll('si'), (n) => n.textContent)
    : [];
  let text = '';
  for (const path of Object.keys(parts)
    .filter((k) => k.includes('/sheet'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const doc = parseXml(parts[path]);
    for (const row of doc.querySelectorAll('row')) {
      const cells = Array.from(row.querySelectorAll('c'), (cell) => {
        const value = cell.querySelector('v')?.textContent || cell.querySelector('is')?.textContent || '';
        return (
          (cell.getAttribute('r') || '') +
          '=' +
          (cell.getAttribute('t') === 's' ? (strings[Number(value)] ?? '') : value)
        );
      });
      if (cells.length) text += path.split('/').pop()?.replace('.xml', '') + ' ' + cells.join('\t') + '\n';
      if (text.length > limit) throw Error('表格超过 24000 字，请拆分。');
    }
  }
  return text;
}
async function pdf(file: File) {
  const lib = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  lib.GlobalWorkerOptions.workerSrc = worker.default;
  const task = lib.getDocument({ data: await file.arrayBuffer(), useWorkerFetch: false, disableFontFace: true });
  try {
    const doc = await task.promise;
    if (doc.numPages > 60) throw Error('PDF 最多 60 页。');
    let text = '';
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const str = content.items
        .map((t) => ('str' in t ? t.str + (t.hasEOL ? '\n' : ' ') : ''))
        .join('')
        .trim();
      if (str) text += '第 ' + i + ' 页\n' + str + '\n';
      if (text.length > limit) throw Error('PDF 正文超过 24000 字，请拆分。');
      page.cleanup();
    }
    return text;
  } finally {
    await task.destroy();
  }
}
export async function readText(file: File) {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (file.size > 8 * 1024 * 1024) throw Error('文档不能超过 8 MiB。');
  let result = '';
  if (ext === 'pdf') result = await pdf(file);
  else if (['docx', 'xlsx'].includes(ext)) result = await office(file, ext === 'docx');
  else if (['txt', 'md', 'csv', 'json', 'srt', 'vtt', 'log', 'tsv'].includes(ext)) {
    result = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } else throw Error('不支持该格式，请使用 PDF、DOCX、XLSX 或文本文件。');
  if (!result.trim() || result.includes('\0')) throw Error('没有找到可读文字。扫描件请改传页面截图。');
  if (result.length > limit) throw Error('文档超过 24000 字，请拆分后再选择。');
  return result;
}
