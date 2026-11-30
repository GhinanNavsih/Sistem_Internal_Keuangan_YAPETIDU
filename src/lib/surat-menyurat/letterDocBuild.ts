import { formatPenandatanganJabatan, jabatanWithSatker, TUGAS_TEXT, type LetterDraftPayload } from './templates';
import { formatNipy, SAINTEK_BLUE, type LetterDoc, type LetterMark, type LetterNode } from './letterDoc';

export interface LetterDocOptions {
  isYapetidu: boolean;
  isRektorat?: boolean;
}

export function isRektoratSatker(satkerId: string | undefined, satkerName?: string): boolean {
  const id = satkerId || satkerName?.trim().toLowerCase().replace(/\s+/g, '_');
  return id === 'sekretariat_rektorat' || id === 'rektorat';
}

const bold: LetterMark = { type: 'bold' };
const italic: LetterMark = { type: 'italic' };
const underline: LetterMark = { type: 'underline' };
const size = (fontSize: number): LetterMark => ({ type: 'textStyle', attrs: { fontSize } });

/** Fakultas Sains & Teknologi letterhead: the UNIPDU seal beside blue Arial lines. */
const saintekText = (fontSize: number): LetterMark => ({
  type: 'textStyle',
  attrs: { fontSize, fontFamily: 'Arial', color: SAINTEK_BLUE },
});

/** Matches the faculty by its name, so "FAK. SAINS DAN TEKNOLOGI" and "Fakultas Sains & Teknologi" both count. */
export function isFakultasSainsSatker(satkerName?: string): boolean {
  const name = (satkerName || '').toLowerCase();
  return /sains/.test(name) && /teknologi/.test(name);
}

/** Text with its line breaks as hard breaks inside one paragraph. */
function inline(value: string, marks: LetterMark[] = []): LetterNode[] {
  const nodes: LetterNode[] = [];
  value.split('\n').forEach((line, index) => {
    if (index > 0) nodes.push({ type: 'hardBreak' });
    if (line) nodes.push({ type: 'text', text: line, ...(marks.length ? { marks } : {}) });
  });
  return nodes;
}

function paragraph(content: LetterNode[], attrs: Record<string, unknown> = {}): LetterNode {
  return { type: 'paragraph', ...(Object.keys(attrs).length ? { attrs } : {}), ...(content.length ? { content } : {}) };
}

/** A line of a fixed block (letterhead, recipient, signature): flush, centered or left, no space after. */
const line = (content: LetterNode[], textAlign: 'left' | 'center', extra: Record<string, unknown> = {}) =>
  paragraph(content, { textAlign, firstLine: false, after: 0, ...extra });

/** One "Label : value" line of the body. `field` marks the rows the employee pickers fill. */
function detailRow(label: string, value: string, field?: string): LetterNode {
  return {
    type: 'detailRow',
    ...(field ? { attrs: { field } } : {}),
    content: [
      { type: 'rowLabel', content: inline(label) },
      { type: 'rowSep', content: inline(':') },
      { type: 'rowValue', ...(value ? { content: inline(value) } : {}) },
    ],
  };
}

/**
 * The body of a Surat Tugas: who gives the task (the signer), who receives it, and the event, each as rows.
 * The task giver's rows start as the signer; the person and event rows are left for the writer to fill.
 */
function taskBody(draft: LetterDraftPayload): LetterNode[] {
  const lead = (text: string, after: number) => paragraph(inline(text), { textAlign: 'left', firstLine: false, after });
  const signerTitle = draft.taskAssigner ? draft.penandatanganJabatan : jabatanWithSatker(draft.penandatanganJabatan, draft.satkerName);
  return [
    lead(TUGAS_TEXT.pemberi, 0),
    detailRow('Nama', draft.penandatanganNama, 'pemberiNama'),
    detailRow('NIPY', formatNipy(draft.penandatanganNipy), 'pemberiNipy'),
    detailRow('Jabatan', signerTitle, 'pemberiJabatan'),
    lead(TUGAS_TEXT.penerima, 12),
    detailRow('Nama', '', 'pegawaiNama'),
    detailRow('NIPY', '', 'pegawaiNipy'),
    detailRow('Jabatan', '', 'pegawaiJabatan'),
    detailRow('Program Studi/Jurusan', '', 'pegawaiUnit'),
    lead(TUGAS_TEXT.kegiatan, 12),
    detailRow('Kegiatan', '', 'kegiatan'),
    detailRow('Hari/tanggal', ''),
    detailRow('Pukul', ''),
    detailRow('Tempat', ''),
    paragraph(inline(TUGAS_TEXT.penutup), { textAlign: 'left', firstLine: false }),
  ];
}

/**
 * Lays a letter's fields out as the document the editor works on: letterhead, numbered rows, recipient,
 * greetings, body, closing and signature. Older letters and the templates hold their body as three plain
 * paragraphs, which become ordinary paragraphs here.
 */
export function buildLetterDoc(draft: LetterDraftPayload, { isYapetidu, isRektorat }: LetterDocOptions): LetterDoc {
  const content: LetterNode[] = [];
  const isTask = draft.templateType === 'tugas';
  // A Surat Tugas from the current template: a title and number, then rows. One written before keeps its own layout.
  const taskRows = isTask && draft.isiParagraf1 === TUGAS_TEXT.pemberi;

  // Letterhead
  const useRektoratHeader = isRektorat && !isYapetidu;
  const useSaintekHeader = !isYapetidu && !useRektoratHeader && isFakultasSainsSatker(draft.satkerName);
  const kopVariant = useRektoratHeader ? 'rektorat' : useSaintekHeader ? 'saintek' : null;
  const kopLines: LetterNode[] = useRektoratHeader ? [
    line(inline('√ Fak. Ilmu Kesehatan    √ Fak. Bisnis, Bahasa dan Pendidikan'), 'left'),
    line(inline('√ Fak. Agama Islam  √ Fak. Sains & Teknologi √ Program Pasca Sarjana'), 'left'),
    line(inline('SK. MENDIKNAS RI NOMOR : 121/D/O/2001'), 'left'),
  ] : useSaintekHeader ? [
    line(inline('UNIVERSITAS PESANTREN TINGGI DARUL ULUM JOMBANG', [saintekText(12)]), 'left'),
    line(inline('FAKULTAS SAINS DAN TEKNOLOGI', [bold, saintekText(20)]), 'left'),
    line([
      { type: 'text', text: 'Program Studi : ', marks: [bold, saintekText(12)] },
      { type: 'text', text: '☑ Sistem Informasi (S1)    ☑ Matematika (S1)', marks: [saintekText(12)] },
    ], 'left'),
    line(inline('Kantor : Kampus Utama Unipdu Jombang Telp. 0321 - 876771 , 873655 (Hunting) / 876771', [saintekText(8)]), 'left'),
    line(inline('Fax. 0321 - 876771          website : saintek.unipdu.ac.id          email : saintek@unipdu.ac.id', [saintekText(8)]), 'left'),
  ] : [
    line(inline(isYapetidu ?"YAYASAN PESANTREN TINGGI DARUL 'ULUM JOMBANG" : 'UNIVERSITAS PESANTREN TINGGI DARUL ULUM', [bold, size(13.5)]), 'center'),
    line(inline((draft.satkerName || 'SATUAN KERJA').toUpperCase(), [bold]), 'center', { after: 2 }),
    line(inline('Alamat: PP Darul Ulum, Tromol Pos 10 Peterongan Jombang Jawa Timur 61481', [size(8.5)]), 'center'),
    line(
      inline(
        ['Website: unipdu.ac.id', draft.satkerHeadEmail ? `email: ${draft.satkerHeadEmail}` : '', draft.satkerHeadPhone ? `Telp. ${draft.satkerHeadPhone}` : ''].filter(Boolean).join(' | '),
        [size(8.5)],
      ),
      'center',
    ),
  ];
  content.push({
    type: 'kop',
    attrs: { logo: isYapetidu ? 'yapetidu' : 'unipdu', ...(kopVariant && { variant: kopVariant }) },
    content: kopLines,
  });

  // Nomor, Lampiran, Hal
  const row = (label: string, field: string, value: LetterNode[], labelMarks: LetterMark[] = [], align?: 'center'): LetterNode => ({
    type: 'labelRow',
    attrs: { field, ...(align && { align }) },
    content: [
      { type: 'rowLabel', content: inline(label, labelMarks) },
      { type: 'rowSep', content: inline(':', labelMarks) },
      { type: 'rowValue', ...(value.length ? { content: value } : {}) },
    ],
  });
  if (taskRows) {
    // "SURAT TUGAS" and its number, centred. The record's subject and recipient come from the rows below.
    content.push(
      line(inline('SURAT TUGAS', [bold, underline]), 'center'),
      row('No', 'nomorSurat', inline(draft.nomorSurat, [bold]), [bold], 'center'),
    );
  } else {
    content.push(
      row('Nomor', 'nomorSurat', inline(draft.nomorSurat, [bold])),
      row('Lampiran', 'lampiranKeterangan', inline(draft.lampiranKeterangan || '-')),
      row('Hal', 'perihal', inline(draft.perihal || 'Surat Dinas', [bold, underline])),
    );

    // Kepada Yth.
    content.push(line(inline('Kepada Yth.'), 'left', { field: 'tujuanLabel', textAlign: 'left' }));
    (draft.tujuanNama || 'Bapak / Ibu').split('\n').forEach((name) => {
      content.push(line(inline(name, [bold]), 'left', { field: 'tujuanNama' }));
    });
    content.push(line(inline(draft.tujuanAlamatKota || 'di Tempat', [italic]), 'left', { field: 'tujuanAlamatKota', after: 14 }));
  }

  // Opening greeting, task giver, body
  if (draft.salamPembuka) content.push(paragraph(inline(draft.salamPembuka, [italic]), { textAlign: 'left', firstLine: false }));
  if (taskRows) {
    content.push(...taskBody(draft));
  } else {
    if (isTask) content.push({ type: 'taskAssigner' });
    if (draft.isiParagraf1.trim()) content.push(paragraph(inline(draft.isiParagraf1)));
    if (isTask) content.push({ type: 'taskPeople' });
    // The detail block (dates, names, table-like lines) sat indented and without a first-line indent.
    if (draft.isiParagraf2.trim()) content.push(paragraph(inline(draft.isiParagraf2), { indent: 1, firstLine: false }));
    if (draft.isiParagraf3.trim()) content.push(paragraph(inline(draft.isiParagraf3)));
    if (!draft.isiParagraf1.trim() && !draft.isiParagraf2.trim() && !draft.isiParagraf3.trim()) content.push(paragraph([]));
  }

  // Closing greeting and signature, kept together on one page
  const title = isTask && draft.taskAssigner ? draft.penandatanganJabatan : formatPenandatanganJabatan(draft.penandatanganJabatan, draft.satkerName);
  const signature: LetterNode[] = [
    line([{ type: 'text', text: 'Jombang, ' }, { type: 'letterDate', attrs: { value: draft.tanggalSurat } }], 'center'),
    line(inline(`${title},`), 'center', { field: 'penandatanganJabatan' }),
    { type: 'signSpace' },
    line(inline(draft.penandatanganNama, [bold, underline]), 'center', { field: 'penandatanganNama' }),
    ...(draft.penandatanganNipy ? [line(inline(`NIPY: ${draft.penandatanganNipy}`), 'center', { field: 'penandatanganNipy' })] : []),
  ];
  content.push({
    type: 'closing',
    content: [...(draft.salamPenutup ? [line(inline(draft.salamPenutup, [italic]), 'left')] : []), { type: 'signatureBlock', content: signature }],
  });

  return { type: 'doc', content };
}
