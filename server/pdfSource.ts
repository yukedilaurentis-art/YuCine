import zlib from 'zlib';
import { isCodeJunkTitle, isRandomCodeTitle } from '../shared/workFilter.js';

// Fonte em PDF: catálogo em PDF cheio de links, cada link com o título da
// obra antes/perto dele. Lê texto (Tj/TJ, com posição quando dá) e as
// anotações /URI do PDF, incluindo streams comprimidos (FlateDecode) e
// object streams. Sem dependência nova e sem baixar nada além do PDF.

export interface PdfLink {
  url: string;
  title: string;
  context: string;
}

export interface PdfDocument {
  title: string;
  links: PdfLink[];
  textLines: string[];
}

function decodePdfStringBytes(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // UTF-16BE com BOM.
    const swapped = Buffer.alloc(bytes.length - 2);
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      swapped[i - 2] = bytes[i + 1];
      swapped[i - 1] = bytes[i];
    }
    return swapped.toString('utf16le');
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString('utf16le');
  }
  // PDFDocEncoding/Latin-1 aproxima bem o português nesses catálogos.
  return bytes.toString('latin1');
}

/** String literal PDF "(...)" a partir do '(' em start; devolve texto e fim. */
function parseLiteralString(text: string, start: number): { value: string; end: number } | null {
  if (text[start] !== '(') return null;
  const bytes: number[] = [];
  let depth = 1;
  let i = start + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === '\\') {
      const next = text[i + 1] || '';
      if (/[0-7]/.test(next)) {
        let octal = next;
        let j = i + 2;
        while (j < text.length && octal.length < 3 && /[0-7]/.test(text[j])) { octal += text[j]; j += 1; }
        bytes.push(parseInt(octal, 8) & 0xff);
        i = j;
        continue;
      }
      const escapes: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
      if (next in escapes) { bytes.push(escapes[next]); i += 2; continue; }
      if (next === '\n' || next === '\r') { i += 2; if (next === '\r' && text[i] === '\n') i += 1; continue; }
      bytes.push(next.charCodeAt(0) & 0xff);
      i += 2;
      continue;
    }
    if (ch === '(') { depth += 1; bytes.push(40); i += 1; continue; }
    if (ch === ')') {
      depth -= 1;
      if (depth > 0) bytes.push(41);
      i += 1;
      continue;
    }
    bytes.push(ch.charCodeAt(0) & 0xff);
    i += 1;
  }
  return { value: decodePdfStringBytes(Buffer.from(bytes)), end: i };
}

function parseHexString(text: string, start: number): { value: string; end: number } | null {
  if (text[start] !== '<' || text[start + 1] === '<') return null;
  const close = text.indexOf('>', start + 1);
  if (close < 0) return null;
  const hex = text.slice(start + 1, close).replace(/[^0-9a-fA-F]/g, '');
  if (!hex) return { value: '', end: close + 1 };
  const padded = hex.length % 2 ? `${hex}0` : hex;
  return { value: decodePdfStringBytes(Buffer.from(padded, 'hex')), end: close + 1 };
}

function parsePdfStringAt(text: string, start: number): { value: string; end: number } | null {
  return parseLiteralString(text, start) || parseHexString(text, start);
}

function inflateStream(data: Buffer): Buffer | null {
  for (const fn of [zlib.inflateSync, zlib.inflateRawSync, zlib.gunzipSync]) {
    try { return fn(data); } catch { /* tenta o outro */ }
  }
  return null;
}

function decodeAsciiHex(data: Buffer): Buffer {
  const hex = data.toString('latin1').split('>')[0].replace(/[^0-9a-fA-F]/g, '');
  return Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex');
}

function decodeAscii85(data: Buffer): Buffer {
  const text = data.toString('latin1').replace(/^<~/, '').split('~>')[0].replace(/\s+/g, '');
  const out: number[] = [];
  let group: number[] = [];
  const flush = (count = group.length) => {
    const padded = [...group, ...Array(5 - group.length).fill(84)];
    let value = 0;
    for (const digit of padded) value = value * 85 + digit;
    const bytes = [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
    out.push(...bytes.slice(0, Math.max(0, count - 1)));
    group = [];
  };
  for (const ch of text) {
    if (ch === 'z' && !group.length) { out.push(0, 0, 0, 0); continue; }
    const digit = ch.charCodeAt(0) - 33;
    if (digit < 0 || digit > 84) continue;
    group.push(digit);
    if (group.length === 5) flush(5);
  }
  if (group.length > 1) flush(group.length);
  return Buffer.from(out);
}

function decodeRunLength(data: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < data.length;) {
    const length = data[i++];
    if (length === 128) break;
    if (length < 128) {
      out.push(...data.subarray(i, i + length + 1));
      i += length + 1;
    } else if (i < data.length) {
      out.push(...Array(257 - length).fill(data[i++]));
    }
  }
  return Buffer.from(out);
}

function decodePdfStream(data: Buffer, dictionary: string): Buffer {
  let current = data;
  const filters = [...dictionary.matchAll(/\/(FlateDecode|Fl|ASCIIHexDecode|AHx|ASCII85Decode|A85|RunLengthDecode|RL|LZWDecode|LZW)\b/g)]
    .map((m) => m[1]);
  // Sem /Filter declarado, tenta os formatos mesmo assim: PDF gerado por
  // ferramenta estranha não pode virar "não consegui ler".
  const attempts = filters.length ? filters : ['FlateDecode', 'ASCII85Decode', 'ASCIIHexDecode'];
  for (const filter of attempts) {
    try {
      if (/Flate|^Fl$/.test(filter)) current = inflateStream(current) || current;
      else if (/ASCIIHex|AHx/.test(filter)) current = decodeAsciiHex(current);
      else if (/ASCII85|A85/.test(filter)) current = decodeAscii85(current);
      else if (/RunLength|^RL$/.test(filter)) current = decodeRunLength(current);
      // LZW sem decodificador próprio: o corpo cru continua nos chunks e
      // qualquer URL/anotação fora do stream ainda é lida.
    } catch { /* mantém o que já tinha */ }
  }
  return current;
}

/** Chunks de texto do PDF: corpo cru + cada stream decodificado. */
function pdfChunks(buffer: Buffer): { all: string[]; text: string[] } {
  const raw = buffer.toString('latin1');
  const chunks: string[] = [raw];
  const textChunks: string[] = [];
  const streamRanges: Array<[number, number]> = [];
  // Strings UTF-16 soltas (anotação/link sem texto visível) também entram.
  try { chunks.push(buffer.toString('utf16le')); } catch { /* opcional */ }
  try {
    const swapped = Buffer.alloc(buffer.length - (buffer.length % 2));
    for (let i = 0; i + 1 < buffer.length; i += 2) {
      swapped[i] = buffer[i + 1];
      swapped[i + 1] = buffer[i];
    }
    chunks.push(swapped.toString('utf16le'));
  } catch { /* opcional */ }
  const streamRe = /stream(?:\r\n|\n|\r|\s)/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(raw))) {
    const start = m.index + m[0].length;
    const dictionary = raw.slice(Math.max(0, m.index - 3000), m.index);
    const lengthMatch = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dictionary.split('obj').pop() || '');
    let end = raw.indexOf('endstream', start);
    if (lengthMatch) {
      const declaredEnd = start + Number(lengthMatch[1]);
      if (declaredEnd > start && declaredEnd <= buffer.length) end = declaredEnd;
    }
    if (end < 0) break;
    let data = buffer.subarray(start, end);
    if (!lengthMatch) {
      if (data.length && data[data.length - 1] === 0x0a) data = data.subarray(0, data.length - 1);
      if (data.length && data[data.length - 1] === 0x0d) data = data.subarray(0, data.length - 1);
    }
    streamRanges.push([start, end]);
    const decoded = decodePdfStream(data, dictionary);
    chunks.push(decoded.toString('latin1'));
    textChunks.push(decoded.toString('latin1'));
    try { chunks.push(decoded.toString('utf16le')); } catch { /* opcional */ }
    streamRe.lastIndex = Math.max(end, start) + 'endstream'.length;
  }
  let rawWithoutStreams = '';
  let cursor = 0;
  for (const [start, end] of streamRanges) {
    rawWithoutStreams += `${raw.slice(cursor, start)} `;
    cursor = Math.max(cursor, end);
  }
  rawWithoutStreams += raw.slice(cursor);
  return { all: chunks, text: [rawWithoutStreams, ...textChunks] };
}

// ToUnicode CMap: PDF de Canva/Google Docs costuma gravar o texto como
// código de glifo, não como letra. Sem o mapa, o título antes do link
// vira lixo e a obra não vincula com o catálogo.
function parseToUnicode(chunks: string[]): Map<number, string> {
  const map = new Map<number, string>();
  const decodeDst = (hex: string): string => {
    const clean = hex.replace(/[^0-9a-fA-F]/g, '');
    if (!clean) return '';
    const padded = clean.length % 2 ? `${clean}0` : clean;
    const bytes = Buffer.from(padded, 'hex');
    if (bytes.length >= 2 && bytes.length % 2 === 0) {
      const swapped = Buffer.alloc(bytes.length);
      for (let i = 0; i + 1 < bytes.length; i += 2) {
        swapped[i] = bytes[i + 1];
        swapped[i + 1] = bytes[i];
      }
      const text = swapped.toString('utf16le');
      if (/^[\x20-\x7e\u00a0-\u024f\u2010-\u2027]*$/.test(text)) return text;
    }
    return bytes.toString('latin1');
  };
  for (const chunk of chunks) {
    if (!chunk.includes('beginbf')) continue;
    for (const m of chunk.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      // bfchar e também o começo de bfrange; bfrange é refeito abaixo.
      map.set(parseInt(m[1], 16), decodeDst(m[2]));
    }
    for (const m of chunk.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      const from = parseInt(m[1], 16);
      const to = parseInt(m[2], 16);
      const dst = parseInt(m[3], 16);
      if (to - from < 0 || to - from > 4096) continue;
      for (let code = from; code <= to; code += 1) {
        map.set(code, decodeDst((dst + (code - from)).toString(16).padStart(m[3].length, '0')));
      }
    }
    for (const m of chunk.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([^\]]*)\]/g)) {
      const from = parseInt(m[1], 16);
      const dsts = [...m[3].matchAll(/<([0-9a-fA-F]+)>/g)];
      dsts.forEach((dst, index) => map.set(from + index, decodeDst(dst[1])));
    }
  }
  return map;
}

function remapEncodedText(value: string, cmap: Map<number, string>): string {
  if (!value || !cmap.size) return value;
  const bytes = [...value].map((ch) => ch.charCodeAt(0) & 0xff);
  // Código de 2 bytes (fonte CID) ou de 1 byte: usa o que casar mais.
  const tryWidth = (width: 1 | 2): { text: string; hits: number; total: number } => {
    let text = '';
    let hits = 0;
    let total = 0;
    for (let i = 0; i + width <= bytes.length; i += width) {
      const code = width === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
      total += 1;
      const mapped = cmap.get(code);
      if (mapped !== undefined) { hits += 1; text += mapped; }
      else if (code >= 32 && code < 127) text += String.fromCharCode(code);
    }
    return { text, hits, total };
  };
  const readable = (text: string) => (text.match(/[A-Za-zÀ-ÿ0-9 ]/g) || []).length;
  const candidates = [tryWidth(2), tryWidth(1)]
    .filter((c) => c.total > 0 && c.hits / c.total >= 0.6 && readable(c.text) >= 2)
    .sort((a, b) => readable(b.text) - readable(a.text));
  // Só troca se o texto cru não já for legível (não estraga PDF normal).
  const rawReadable = readable(value) / Math.max(1, value.length);
  if (candidates.length && (rawReadable < 0.7 || /[\x00-\x08\x0e-\x1f]/.test(value))) {
    return candidates[0].text;
  }
  return value;
}

// Objeto indireto "12 0 obj ... endobj": /URI, /Contents e /Title muitas
// vezes apontam para outro objeto em vez de trazer a string na hora.
// Era link de PDF sumindo sem deixar rastro.
function indirectObjectBody(chunks: string[], num: string, gen: string): string {
  const re = new RegExp(`(?:^|\\n)${num}\\s+${gen}\\s+obj\\b([\\s\\S]*?)endobj`);
  for (const chunk of chunks) {
    const m = re.exec(chunk);
    if (m) return m[1];
  }
  return '';
}

function resolvePdfStringValue(
  chunks: string[],
  text: string,
  start: number,
  cmap: Map<number, string>,
): { value: string; end: number } | null {
  const direct = parsePdfStringAt(text, start);
  if (direct) return { value: remapEncodedText(direct.value, cmap), end: direct.end };
  const ref = /^(\d+)\s+(\d+)\s+R\b/.exec(text.slice(start, start + 32));
  if (!ref) return null;
  const body = indirectObjectBody(chunks, ref[1], ref[2]).trim();
  if (!body) return null;
  const at = Math.min(
    ...[body.indexOf('('), body.indexOf('<')].filter((n) => n >= 0),
  );
  if (!Number.isFinite(at)) return null;
  const parsed = parsePdfStringAt(body, at);
  if (!parsed) return null;
  return { value: remapEncodedText(parsed.value, cmap), end: start + ref[0].length };
}

interface TextLine { text: string; y: number | null; order: number }

function cleanLine(text: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

/** Linhas de texto dos content streams, com Y quando Tm/Td informam. */
function extractTextLines(chunks: string[], cmap: Map<number, string>): TextLine[] {
  const lines: TextLine[] = [];
  let order = 0;
  for (const chunk of chunks) {
    if (!/(?:Tj|TJ|BT|Tf)\b/.test(chunk)) continue;
    let x = 0;
    let y: number | null = null;
    let pending = '';
    let pendingY: number | null = null;
    const flush = () => {
      const text = cleanLine(pending);
      if (text) lines.push({ text, y: pendingY, order: order++ });
      pending = '';
      pendingY = null;
    };
    let i = 0;
    while (i < chunk.length) {
      const ch = chunk[i];
      if (ch === '(' || (ch === '<' && chunk[i + 1] !== '<')) {
        const parsed = parsePdfStringAt(chunk, i);
        if (parsed) {
          if (!pending) pendingY = y;
          pending += remapEncodedText(parsed.value, cmap);
          i = parsed.end;
          continue;
        }
      }
      if (ch === '[') {
        // Array TJ: strings com ajustes de espaçamento entre elas.
        let j = i + 1;
        let joined = '';
        let depth = 1;
        while (j < chunk.length && depth > 0) {
          const c = chunk[j];
          if (c === '(' || (c === '<' && chunk[j + 1] !== '<')) {
            const parsed = parsePdfStringAt(chunk, j);
            if (parsed) { joined += remapEncodedText(parsed.value, cmap); j = parsed.end; continue; }
          }
          if (c === '[') depth += 1;
          if (c === ']') depth -= 1;
          const num = /^-?\d+(?:\.\d+)?/.exec(chunk.slice(j, j + 16));
          if (num && depth === 1) {
            // Ajuste grande negativo = espaço entre palavras.
            if (Number(num[0]) < -120 && joined && !joined.endsWith(' ')) joined += ' ';
            j += num[0].length;
            continue;
          }
          j += 1;
        }
        if (joined) {
          if (!pending) pendingY = y;
          pending += joined;
        }
        i = j;
        continue;
      }
      const op = /^(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(Td|TD)\b/.exec(chunk.slice(i, i + 48));
      if (op) {
        flush();
        x += Number(op[1]);
        y = (y ?? 0) + Number(op[2]);
        i += op[0].length;
        continue;
      }
      const tm = /^(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm\b/
        .exec(chunk.slice(i, i + 96));
      if (tm) {
        flush();
        x = Number(tm[5]);
        y = Number(tm[6]);
        i += tm[0].length;
        continue;
      }
      if (/^T\*/.test(chunk.slice(i, i + 3)) || /^(?:Tj|TJ|'|")\b/.test(chunk.slice(i, i + 4))) {
        flush();
        i += 2;
        continue;
      }
      if (/^ET\b/.test(chunk.slice(i, i + 3))) { flush(); i += 2; continue; }
      i += 1;
    }
    flush();
    void x;
  }
  // Sem operador de texto (PDF simples): strings literais soltas viram linhas.
  if (!lines.length) {
    for (const chunk of chunks) {
      let i = 0;
      while (i < chunk.length) {
        if (chunk[i] === '(') {
          const parsed = parseLiteralString(chunk, i);
          if (parsed) {
            const text = cleanLine(parsed.value);
            if (text.length >= 2 && !/^(D:|Identity|Adobe|WinAnsi|MacRoman)/.test(text)) {
              lines.push({ text, y: null, order: order++ });
            }
            i = parsed.end;
            continue;
          }
        }
        i += 1;
      }
    }
  }
  return lines;
}

interface UriAnnotation { url: string; rectY: number | null; contents: string; order: number }

function extractUriAnnotations(chunks: string[], cmap: Map<number, string>): UriAnnotation[] {
  const out: UriAnnotation[] = [];
  const seen = new Set<string>();
  let order = 0;
  for (const chunk of chunks) {
    const uriRe = /\/(?:URI|URL|F|Link)\s*(?=\(|<|\d+\s+\d+\s+R)/g;
    let m: RegExpExecArray | null;
    while ((m = uriRe.exec(chunk))) {
      const start = m.index + m[0].length;
      const parsed = resolvePdfStringValue(chunks, chunk, start, cmap);
      if (!parsed) continue;
      let url = parsed.value.trim().replace(/\s+/g, '')
        .replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/&amp;/gi, '&');
      for (let i = 0; i < 3; i++) {
        try {
          const next = decodeURIComponent(url);
          if (next === url) break;
          url = next;
        } catch { break; }
      }
      if (/^\/\//.test(url)) url = `https:${url}`;
      else if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(url)) url = `https://${url}`;
      if (!/^(?:https?:\/\/|\/)/i.test(url)) continue;
      // Rect/Contents do mesmo dicionário de anotação, ao redor do /URI.
      const aroundStart = Math.max(0, m.index - 900);
      const around = chunk.slice(aroundStart, Math.min(chunk.length, parsed.end + 900));
      // Rect/Contents mais perto deste /URI: anotação vizinha no mesmo
      // chunk não pode emprestar posição/título para este link.
      const uriAt = m.index - aroundStart;
      const rect = [...around.matchAll(/\/Rect\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/g)]
        .sort((a, b) => Math.abs((a.index || 0) - uriAt) - Math.abs((b.index || 0) - uriAt))[0];
      const rectY = rect ? Math.max(Number(rect[2]), Number(rect[4])) : null;
      let contents = '';
      const contentsAt = [...around.matchAll(/\/(?:Contents|Alt)\s*(?=\(|<|\d+\s+\d+\s+R)/g)]
        .sort((a, b) => Math.abs((a.index || 0) - uriAt) - Math.abs((b.index || 0) - uriAt))[0]?.index ?? -1;
      if (contentsAt >= 0) {
        const afterKey = around.slice(contentsAt).match(/^\/(?:Contents|Alt)\s*/)?.[0].length || 0;
        contents = cleanLine(resolvePdfStringValue(chunks, around, contentsAt + afterKey, cmap)?.value || '');
      }
      const key = `${url}\u0000${rectY ?? ''}\u0000${order}`;
      if (seen.has(url) && !contents) {
        // Mesmo link repetido (cabeçalho/rodapé) não duplica a obra.
        const previous = out.find((a) => a.url === url);
        if (previous && rectY !== null && previous.rectY === null) previous.rectY = rectY;
        continue;
      }
      seen.add(key);
      seen.add(url);
      out.push({ url, rectY, contents, order: order++ });
    }
  }
  return out;
}

const GENERIC_LINE_RE =
  /^(assistir|assista|play|ver agora|ver|abrir|download|baixar|clique aqui|clique|link|drive|google drive|video|vídeo|filme|serie|série|episodio|episódio|player|stream|watch|p[aá]gina \d+|\d+|▶|►)$/i;

function isTitleLine(text: string): boolean {
  const line = cleanLine(text);
  return line.length >= 2 && !GENERIC_LINE_RE.test(line)
    && !isCodeJunkTitle(line) && !isRandomCodeTitle(line)
    && !/(?:https?:\/\/|\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)/i.test(line)
    && !/\.(mp4|mkv|webm|mov|m3u8|mpd)(?:[?#]|$)/i.test(line);
}

export function parsePdf(buffer: Buffer): PdfDocument {
  const chunkSets = pdfChunks(buffer);
  const chunks = chunkSets.all;
  const cmap = parseToUnicode(chunkSets.text);
  const lines = extractTextLines(chunkSets.text, cmap);
  const annotations = extractUriAnnotations(chunks, cmap);

  // Título do documento: /Title dos metadados ou primeira linha forte.
  let docTitle = '';
  for (const chunk of chunkSets.text) {
    const at = chunk.search(/\/Title\s*(?=\(|<|\d+\s+\d+\s+R)/);
    if (at < 0) continue;
    const afterKey = chunk.slice(at).match(/^\/Title\s*/)?.[0].length || 0;
    {
      docTitle = cleanLine(resolvePdfStringValue(chunks, chunk, at + afterKey, cmap)?.value || '');
      if (docTitle) break;
    }
  }
  const docTitleFromMetadata = Boolean(docTitle);
  if (!docTitle) docTitle = lines.find((l) => isTitleLine(l.text))?.text || '';

  // Linha igual ao /Title do documento é cabeçalho do catálogo, não
  // título do primeiro link. Sem metadado, a primeira linha pode ser
  // a primeira obra e continua valendo.
  const titleLines = lines.filter((l) => isTitleLine(l.text)
    && !(docTitleFromMetadata && cleanLine(l.text) === cleanLine(docTitle)));
  const usedTitleOrders = new Set<number>();
  const links: PdfLink[] = [];
  const byUrl = new Map<string, PdfLink>();

  const addLink = (url: string, title: string, context: string) => {
    let cleanUrl = url.trim().replace(/\s+/g, '').replace(/[),.;]+$/, '')

      .replace(/\\\//g, '/').replace(/\\u0026/gi, '&').replace(/&amp;/gi, '&');
    // Linhas vizinhas só com links não viram um link gigante colado.
    const pathAt = cleanUrl.indexOf('/', cleanUrl.indexOf('://') + 3);
    if (pathAt > 0) {
      const secondAt = cleanUrl.slice(pathAt + 1).search(/https?:\/\/|drive\.google\.com\/|docs\.google\.com\//i);
      if (secondAt >= 0) cleanUrl = cleanUrl.slice(0, pathAt + 1 + secondAt);
    }
    for (let i = 0; i < 2; i++) {
      try {
        const next = decodeURIComponent(cleanUrl);
        if (next === cleanUrl) break;
        cleanUrl = next;
      } catch { break; }
    }
    if (/^\/\//.test(cleanUrl)) cleanUrl = `https:${cleanUrl}`;
    else if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(cleanUrl)) cleanUrl = `https://${cleanUrl}`;
    // Redirecionador do Google dentro do PDF: vale o destino, não a
    // página genérica do Google/Drive.
    try {
      const parsed = new URL(cleanUrl);
      if (/(^|\.)google\.[a-z.]+$/i.test(parsed.hostname) && parsed.pathname === '/url') {
        const target = parsed.searchParams.get('q') || parsed.searchParams.get('url');
        if (target) cleanUrl = target;
      }
    } catch { /* segue com o texto cru */ }
    if (!/^(?:https?:\/\/|\/)/i.test(cleanUrl)) return;
    const cleanTitle = isTitleLine(title) ? cleanLine(title).slice(0, 300) : '';
    const existing = byUrl.get(cleanUrl);
    if (existing) {
      if (!existing.title && cleanTitle) {
        existing.title = cleanTitle;
        existing.context = cleanTitle;
      }
      return;
    }
    // Contexto é só o título deste link: título do documento e títulos
    // vizinhos nunca vazam série/episódio para este item.
    void context;
    const link = { url: cleanUrl, title: cleanTitle, context: cleanTitle };
    byUrl.set(cleanUrl, link);
    links.push(link);
  };

  // 1) Anotações /URI: título é o /Contents, a linha logo acima do Rect
  //    (antes do link na página) ou, sem posição, a linha de título na
  //    mesma ordem da lista.
  annotations.forEach((annotation, index) => {
    let title = isTitleLine(annotation.contents) ? annotation.contents : '';
    if (!title && annotation.rectY !== null) {
      const above = titleLines
        .filter((l) => l.y !== null && !usedTitleOrders.has(l.order))
        .map((l) => ({ line: l, dy: (l.y as number) - (annotation.rectY as number) }))
        .filter(({ dy }) => dy >= -14 && dy <= 220)
        // Y repete a cada página: sem pesar a ordem, o link da página 5
        // pegava o título da página 1 que estava na mesma altura.
        .sort((a, b) => (Math.abs(a.dy) + Math.abs(a.line.order - index) * 6)
          - (Math.abs(b.dy) + Math.abs(b.line.order - index) * 6));
      const sameRow = above.find(({ dy }) => Math.abs(dy) <= 14);
      const chosen = sameRow || above.find(({ dy }) => dy > 0) || above[0];
      if (chosen) {
        title = chosen.line.text;
        usedTitleOrders.add(chosen.line.order);
      }
    }
    if (!title) {
      // Ordem da lista: título i para o link i (catálogo título -> link).
      const candidate = titleLines[index] && !usedTitleOrders.has(titleLines[index].order)
        ? titleLines[index]
        : titleLines.find((l) => !usedTitleOrders.has(l.order));
      if (candidate) {
        title = candidate.text;
        usedTitleOrders.add(candidate.order);
      }
    }
    addLink(annotation.url, title, title);
  });

  // 2) URL escrita no texto: título é o texto antes dela na linha ou a
  //    linha anterior (título antes do link).
  lines.forEach((line, index) => {
    for (const m of line.text.matchAll(/(?:https?:\/\/|\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>"']+/gi)) {
      const before = cleanLine(line.text.slice(0, m.index || 0).replace(/[-–—:·|]+$/, ''));
      let title = isTitleLine(before) ? before : '';
      if (!title) {
        for (let back = index - 1; back >= Math.max(0, index - 3); back -= 1) {
          // Linha com link é o item anterior: título dele não é deste.
          if (/(?:https?:\/\/|drive\.google\.com\/|docs\.google\.com\/)/i.test(lines[back].text)) break;
          if (isTitleLine(lines[back].text)) { title = lines[back].text; break; }
        }
      }
      addLink(m[0], title, title);
    }
  });
  // URL quebrada entre linhas do PDF (muito comum em catálogo): junta as
  // linhas sem espaço só para achar o link inteiro do Drive/vídeo; o
  // título é a linha de obra mais perto antes dele na ordem do texto.
  const joinedLines = lines.map((l) => l.text).join('');
  const joinedUrls = [...joinedLines.matchAll(/(?:https?:\/\/|\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>"']+/gi)];
  joinedUrls.forEach((m, urlIndex) => {
    const start = m.index || 0;
    const previous = joinedUrls[urlIndex - 1];
    const segmentStart = previous ? (previous.index || 0) + previous[0].length : 0;
    const segment = joinedLines.slice(segmentStart, start);
    // Só título entre o link anterior e este (URL quebrada em linhas):
    // título de outro item, antes do link anterior, não entra.
    const title = [...titleLines].reverse()
      .find((l) => segment.includes(l.text) && !(docTitleFromMetadata && cleanLine(l.text) === cleanLine(docTitle)))?.text || '';
    addLink(m[0], title, title);
  });
  // URL solta fora do texto extraído (script/objeto): entra sem título e
  // só materializa se for Drive/vídeo com título achado em outro lugar.
  // Também lê strings literais/hexadecimais soltas: anotação indireta e
  // object stream guardam o /URI assim, e era aí que link sumia.
  for (const chunk of chunks) {
    const decoded = chunk.replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
    for (const m of decoded.matchAll(/(?:https?:\/\/|\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>"'\\()]+/gi)) {
      addLink(m[0], '', '');
    }
    let i = 0;
    while (i < chunk.length) {
      if (chunk[i] === '(' || (chunk[i] === '<' && chunk[i + 1] !== '<')) {
        const parsed = parsePdfStringAt(chunk, i);
        if (parsed) {
          const value = parsed.value.trim();
          if (/^(?:https?:\/\/|\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/|\/)/i.test(value)) {
            addLink(value, '', '');
          }
          i = Math.max(parsed.end, i + 1);
          continue;
        }
      }
      i += 1;
    }
  }

  // Link guardado codificado em base64 dentro do PDF também é link.
  for (const chunk of chunks) {
    for (const m of chunk.matchAll(/[A-Za-z0-9+/=_-]{24,}/g)) {
      try {
        const decoded = Buffer.from(m[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        for (const url of decoded.matchAll(/(?:https?:\/\/|\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>"']+/gi)) {
          addLink(url[0], '', '');
        }
      } catch { /* token qualquer */ }
    }
  }

  return { title: docTitle, links, textLines: lines.map((l) => l.text) };
}

export function isPdfBuffer(buffer: Buffer): boolean {
  // Alguns geradores põem lixo/assinatura antes do cabeçalho.
  return buffer.subarray(0, Math.min(buffer.length, 1024 * 1024)).toString('latin1').includes('%PDF-');
}
