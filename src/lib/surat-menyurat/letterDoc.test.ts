import assert from 'node:assert/strict';
import test from 'node:test';
import { detailRowFields, extractLetterFields, formatNipy, letterDocText, sanitizeLetterDoc, withEditorLineEnds, type LetterDoc, type LetterNode } from './letterDoc';
import { buildLetterDoc, isFakultasSainsSatker, isRektoratSatker } from './letterDocBuild';
import { applyTemplateDefaults, getDefaultDraft, parseLetterDraft, type LetterDraftPayload } from './templates';

const TEMPLATES = ['tugas', 'keterangan', 'undangan', 'pengantar', 'permohonan', 'edaran', 'rekomendasi', 'balasan', 'custom'] as const;

function sampleDraft(type: (typeof TEMPLATES)[number] = 'undangan'): LetterDraftPayload {
  const draft = applyTemplateDefaults(getDefaultDraft('Biro Umum', 'Dr. Ahmad', 'Kepala', 'biro@unipdu.ac.id', '0812'), type, 'Biro Umum', 'Dr. Ahmad', 'Kepala');
  return { ...draft, nomorSurat: '185/B.1/AAK/11/2026', tanggalSurat: '2026-11-17', tujuanNama: 'Bapak/Ibu Dosen\nUNIPDU', penandatanganNipy: '11 01 0209 035' };
}
const paragraph = (text: string, attrs?: Record<string, unknown>, marks?: unknown[]): LetterNode => ({
  type: 'paragraph',
  ...(attrs ? { attrs } : {}),
  content: [{ type: 'text', text, ...(marks ? { marks: marks as never } : {}) }],
});
const doc = (...content: LetterNode[]): LetterDoc => ({ type: 'doc', content });
const kinds = (letter: LetterDoc) => letter.content.map((node) => node.type);

test('a letter is laid out as letterhead, numbered rows, recipient, body, closing', () => {
  const letter = buildLetterDoc(sampleDraft(), { isYapetidu: false });
  assert.deepEqual(kinds(letter).filter((type, index, all) => type !== all[index - 1]), ['kop', 'labelRow', 'paragraph', 'closing']);
  assert.equal(letter.content[0].attrs?.logo, 'unipdu');
  assert.equal(buildLetterDoc(sampleDraft(), { isYapetidu: true }).content[0].attrs?.logo, 'yapetidu');
});

test('the Fakultas Sains & Teknologi letterhead has its own layout and passes the server check', () => {
  const draft = { ...sampleDraft(), satkerName: 'FAK. SAINS DAN TEKNOLOGI' };
  const letter = buildLetterDoc(draft, { isYapetidu: false });
  const [kop] = letter.content;
  assert.equal(kop.attrs?.variant, 'saintek');
  assert.equal(kop.content?.[1].content?.[0].text, 'FAKULTAS SAINS DAN TEKNOLOGI');
  assert.deepEqual(sanitizeLetterDoc(letter), letter);
  assert.equal(buildLetterDoc({ ...draft, satkerName: 'Biro Umum' }, { isYapetidu: false }).content[0].attrs?.variant, undefined);
  assert.equal(buildLetterDoc(draft, { isYapetidu: true }).content[0].attrs?.variant, undefined);
  assert.ok(isFakultasSainsSatker('Fakultas Sains & Teknologi'));
  assert.ok(!isFakultasSainsSatker('Sekretariat Rektorat'));
});

test('every template builds a letter the server accepts', () => {
  for (const type of TEMPLATES) {
    const draft = sampleDraft(type);
    const letter = buildLetterDoc(draft, { isYapetidu: false });
    assert.deepEqual(sanitizeLetterDoc(letter), letter, type);
    assert.ok(parseLetterDraft({ ...draft, letterDoc: letter }), type);
  }
});

test('Rektorat stationery follows the letter owner and survives saving', () => {
  assert.ok(isRektoratSatker('sekretariat_rektorat', ''));
  assert.ok(isRektoratSatker('rektorat', ''));
  assert.ok(isRektoratSatker(undefined, ' Sekretariat Rektorat '));
  assert.ok(!isRektoratSatker('biro_umum', 'Rektorat'));

  for (const type of TEMPLATES) {
    const draft = sampleDraft(type);
    const letterDoc = buildLetterDoc(draft, { isYapetidu: false, isRektorat: true });
    const [kop] = letterDoc.content;
    assert.equal(kop.attrs?.variant, 'rektorat');
    assert.match(kop.content?.[2].content?.[0].text ?? '', /121\/D\/O\/2001/);
    assert.deepEqual(parseLetterDraft({ ...draft, letterDoc })?.letterDoc, letterDoc);
    assert.doesNotMatch(letterDocText(letterDoc), /MENDIKNAS/);
  }

  const [foundationKop] = buildLetterDoc(sampleDraft(), { isYapetidu: true, isRektorat: true }).content;
  assert.deepEqual(foundationKop.attrs, { logo: 'yapetidu' });
});

const rowText = (node: LetterNode) => (node.content ?? []).map((part) => (part.content ?? []).map((child) => child.text ?? '').join(''));

test('a Surat Tugas is a title and number, then the task giver, the person and the event as "Label : value" rows', () => {
  const letter = buildLetterDoc(sampleDraft('tugas'), { isYapetidu: false });
  const lines = letter.content.slice(1).map((node) => (node.type === 'detailRow' || node.type === 'labelRow' ? rowText(node).join(' ') : node.type === 'paragraph' ? node.content?.[0]?.text : node.type));
  assert.deepEqual(
    lines,
    [
      'SURAT TUGAS',
      'No : 185/B.1/AAK/11/2026',
      'Yang bertanda tangan di bawah ini:',
      'Nama : Dr. Ahmad',
      'NIPY : 11 010209 035',
      'Jabatan : Kepala Biro Umum',
      'dengan ini menugaskan kepada:',
      'Nama : ',
      'NIPY : ',
      'Jabatan : ',
      'Program Studi/Jurusan : ',
      'Untuk menghadiri undangan kegiatan:',
      'Kegiatan : ',
      'Hari/tanggal : ',
      'Pukul : ',
      'Tempat : ',
      'Demikian surat tugas ini dibuat untuk dilaksanakan sebagaimana mestinya.',
      'closing',
    ],
  );
  // No greetings, no Lampiran/Hal rows and no "Kepada Yth." block.
  assert.equal(letter.content.at(-1)?.content?.[0].type, 'signatureBlock');
  assert.deepEqual(letter.content[2].attrs, { field: 'nomorSurat', align: 'center' });
  assert.ok(!kinds(letter).includes('taskPeople') && !kinds(letter).includes('taskAssigner'));
  assert.deepEqual([...detailRowFields(letter)], ['pemberiNama', 'pemberiNipy', 'pemberiJabatan', 'pegawaiNama', 'pegawaiNipy', 'pegawaiJabatan', 'pegawaiUnit', 'kegiatan']);
  assert.deepEqual(sanitizeLetterDoc(letter), letter);
  const fields = extractLetterFields(letter);
  assert.equal(fields.nomorSurat, '185/B.1/AAK/11/2026');
  assert.equal(fields.penandatanganNama, 'Dr. Ahmad');
  // Until the event and people are written, the subject is just "Surat Tugas" and there is no recipient.
  assert.equal(fields.perihal, 'Surat Tugas');
  assert.equal(fields.tujuanNama, '');
  const other = kinds(buildLetterDoc(sampleDraft('undangan'), { isYapetidu: false }));
  assert.ok(!other.includes('detailRow') && !other.includes('taskPeople') && !other.includes('taskAssigner'));
});

test("a Surat Tugas in rows takes its subject from the event and its recipients from the people's names", () => {
  const letter = buildLetterDoc(sampleDraft('tugas'), { isYapetidu: false });
  const write = (field: string, value: string, which = 0) => {
    const node = letter.content.filter((child) => child.attrs?.field === field)[which];
    node.content![2] = { type: 'rowValue', content: [{ type: 'text', text: value }] };
  };
  write('kegiatan', 'Asian Science Editor Conference 2024');
  write('pegawaiNama', 'Siti');
  const second = letter.content.filter((child) => child.attrs?.field?.toString().startsWith('pegawai'));
  letter.content.splice(letter.content.indexOf(second.at(-1)!) + 1, 0, ...structuredClone(second));
  write('pegawaiNama', 'Budi', 1);
  const fields = extractLetterFields(letter);
  assert.equal(fields.perihal, 'Asian Science Editor Conference 2024');
  assert.equal(fields.tujuanNama, 'Siti\nBudi');
});

test('outside a Surat Tugas in rows, the record reads back exactly what each template wrote', () => {
  for (const type of TEMPLATES.filter((template) => template !== 'tugas')) {
    const draft = sampleDraft(type);
    const fields = extractLetterFields(buildLetterDoc(draft, { isYapetidu: false }));
    for (const [key, value] of Object.entries(fields)) {
      const expected = key === 'penandatanganJabatan' ? 'Kepala' : key === 'penandatanganNipy' ? '11 01 0209 035' : draft[key as keyof LetterDraftPayload];
      assert.equal(value, expected, `${type}.${key}`);
    }
  }
});

test('a Surat Tugas written before the rows layout keeps its own body and pickers', () => {
  const older = { ...sampleDraft('tugas'), isiParagraf1: 'Dengan ini memberikan tugas kepada:', isiParagraf2: 'Untuk melaksanakan tugas: rapat', isiParagraf3: 'Demikian.' };
  const letter = buildLetterDoc(older, { isYapetidu: false });
  assert.ok(kinds(letter).includes('taskAssigner') && kinds(letter).includes('taskPeople'));
  assert.ok(!kinds(letter).includes('detailRow'));
  assert.ok(kinds(letter).includes('labelRow') && letter.content.some((node) => node.content?.[0]?.text === 'Kepada Yth.'));
  assert.match(letterDocText(letter), /Untuk melaksanakan tugas: rapat/);
});

test('body rows: only known fields are kept, the three parts are required, and filled rows join the summary', () => {
  const row = (label: string, value: string, attrs?: Record<string, unknown>): LetterNode => ({
    type: 'detailRow',
    ...(attrs ? { attrs } : {}),
    content: [
      { type: 'rowLabel', content: [{ type: 'text', text: label }] },
      { type: 'rowSep', content: [{ type: 'text', text: ':' }] },
      { type: 'rowValue', ...(value ? { content: [{ type: 'text', text: value }] } : {}) },
    ],
  });
  const [kept, dropped] = sanitizeLetterDoc(doc(row('Nama', 'Siti', { field: 'pegawaiNama' }), row('Kegiatan', 'Rapat', { field: 'nomorSurat' })))!.content;
  assert.deepEqual(kept.attrs, { field: 'pegawaiNama' });
  assert.equal(dropped.attrs, undefined);
  assert.equal(sanitizeLetterDoc(doc({ type: 'detailRow', content: [{ type: 'rowLabel' }, { type: 'rowValue' }] })), null);
  assert.equal(
    letterDocText(doc(paragraph('dengan ini menugaskan kepada:'), row('Nama', 'Siti'), row('NIPY', ''), row('Jabatan', 'Dosen tetap'), paragraph('Demikian.'))),
    'dengan ini menugaskan kepada:\n\nNama : Siti\nJabatan : Dosen tetap\n\nDemikian.',
  );
});

test('a Loyalis NIPY is written in its usual groups; other forms are kept', () => {
  assert.equal(formatNipy('12010315295'), '12 010315 295');
  assert.equal(formatNipy('11 011004 022'), '11 011004 022');
  assert.equal(formatNipy(' 14010898001 '), '14 010898 001');
  assert.equal(formatNipy('11 01 0209 035'), '11 010209 035');
  assert.equal(formatNipy('PK-07'), 'PK-07');
  assert.equal(formatNipy(''), '');
});

test('the record fields are read back from the letter as written', () => {
  const draft = sampleDraft();
  const fields = extractLetterFields(buildLetterDoc(draft, { isYapetidu: false }));
  assert.equal(fields.nomorSurat, draft.nomorSurat);
  assert.equal(fields.perihal, draft.perihal);
  assert.equal(fields.lampiranKeterangan, draft.lampiranKeterangan);
  assert.equal(fields.tanggalSurat, '2026-11-17');
  assert.equal(fields.tujuanNama, 'Bapak/Ibu Dosen\nUNIPDU');
  assert.equal(fields.tujuanAlamatKota, draft.tujuanAlamatKota);
  assert.equal(fields.penandatanganNama, 'Dr. Ahmad');
  assert.equal(fields.penandatanganJabatan, draft.penandatanganJabatan);
  assert.equal(fields.penandatanganNipy, '11 01 0209 035');
});

test('editing the letter changes the fields read back; deleting a part empties its field', () => {
  const letter = buildLetterDoc(sampleDraft(), { isYapetidu: false });
  const withValue = (node: LetterNode, text: string): LetterNode => ({
    ...node,
    content: node.content?.map((part) => (part.type === 'rowValue' ? { ...part, content: [{ type: 'text', text }] } : part)),
  });
  const edited: LetterDoc = {
    ...letter,
    content: letter.content
      .filter((node) => !(node.type === 'labelRow' && node.attrs?.field === 'lampiranKeterangan'))
      .map((node) => (node.type === 'labelRow' && node.attrs?.field === 'nomorSurat' ? withValue(node, '999/X') : node)),
  };
  const fields = extractLetterFields(edited);
  assert.equal(fields.nomorSurat, '999/X');
  assert.equal(fields.lampiranKeterangan, '');
});

test('the label and colon of a numbered row are text, and a row saved the old way is upgraded', () => {
  const row = buildLetterDoc(sampleDraft(), { isYapetidu: false }).content.find((node) => node.type === 'labelRow')!;
  assert.deepEqual(row.content?.map((part) => part.type), ['rowLabel', 'rowSep', 'rowValue']);
  assert.equal(row.content?.[0].content?.[0].text, 'Nomor');
  const old: LetterNode = { type: 'labelRow', attrs: { label: 'Hal', field: 'perihal' }, content: [{ type: 'text', text: 'Undangan', marks: [{ type: 'bold' }] }] };
  const [upgraded] = sanitizeLetterDoc(doc(old))!.content;
  assert.deepEqual(upgraded, {
    type: 'labelRow',
    attrs: { field: 'perihal' },
    content: [
      { type: 'rowLabel', content: [{ type: 'text', text: 'Hal' }] },
      { type: 'rowSep', content: [{ type: 'text', text: ':' }] },
      { type: 'rowValue', content: [{ type: 'text', text: 'Undangan', marks: [{ type: 'bold' }] }] },
    ],
  });
  assert.equal(extractLetterFields(doc(upgraded)).perihal, 'Undangan');
});

test('a recipient written over several paragraphs is read as several lines', () => {
  const fields = extractLetterFields(doc(paragraph('Bapak A', { field: 'tujuanNama' }), paragraph('Ibu B', { field: 'tujuanNama' }), paragraph('Tanpa tag')));
  assert.equal(fields.tujuanNama, 'Bapak A\nIbu B');
});

test('summary text leaves out the letterhead, rows, recipient and signature', () => {
  const text = letterDocText(buildLetterDoc(sampleDraft(), { isYapetidu: false }));
  assert.ok(text.includes('Hari / Tanggal:'));
  assert.ok(text.includes("Wassalamu'alaikum"));
  assert.ok(!text.includes('Dr. Ahmad'));
  assert.ok(!text.includes('185/B.1/AAK'));
  assert.ok(!text.includes('Alamat: PP Darul Ulum'));
});

test('tables, lists and the people list appear in the summary', () => {
  const cell = (text: string): LetterNode => ({ type: 'tableCell', content: [paragraph(text)] });
  const text = letterDocText(
    doc(
      { type: 'table', content: [{ type: 'tableRow', content: [cell('No'), cell('Uraian')] }, { type: 'tableRow', content: [cell('1'), cell('Laporan')] }] },
      { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [paragraph('Tiga')] }] },
      { type: 'taskPeople' },
    ),
    [{ id: '1', collection: 'Employees_Loyalis', name: 'Siti', role: 'Staf' }],
  );
  assert.equal(text, 'No | Uraian\n\n1 | Laporan\n\n3. Tiga\n\n1. Siti — Staf');
});

test('formatting the editor makes is accepted and cleaned; defaults are dropped', () => {
  const letter = sanitizeLetterDoc(
    doc(
      paragraph('Judul', { textAlign: 'center', indent: 0, firstLine: true, after: 9, extra: 1 }, [
        { type: 'bold' },
        { type: 'textStyle', attrs: { fontSize: 14, fontFamily: 'Arial', color: '#AA0000', backgroundColor: null, rubbish: 1 } },
      ]),
      paragraph('Biasa', { textAlign: 'justify' }, [{ type: 'textStyle', attrs: { fontSize: null } }]),
    ),
  );
  assert.deepEqual(letter, {
    type: 'doc',
    content: [
      { type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: 'Judul', marks: [{ type: 'bold' }, { type: 'textStyle', attrs: { fontSize: 14, fontFamily: 'Arial', color: '#aa0000' } }] }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Biasa' }] },
    ],
  });
});

test('tables and pictures are accepted', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const table: LetterNode = { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', attrs: { colspan: 2, colwidth: [0, 500] }, content: [paragraph('Judul')] }] }] };
  const result = sanitizeLetterDoc(doc(table, { type: 'image', attrs: { src: png, alt: 'Stempel', width: 40.04, align: 'right', extra: 1 } }));
  assert.deepEqual(result?.content[0], { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', attrs: { colspan: 2 }, content: [paragraph('Judul')] }] }] });
  assert.deepEqual(result?.content[1], { type: 'image', attrs: { src: png, alt: 'Stempel', width: 40, align: 'right' } });
});

test('column widths are kept as percentages and refused when out of range', () => {
  const row = (colwidth: unknown): LetterNode => ({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs: { colwidth }, content: [paragraph('x')] }] }] });
  assert.deepEqual(sanitizeLetterDoc(doc(row([33.34])))?.content[0].content?.[0].content?.[0].attrs, { colwidth: [33.3] });
  assert.equal(sanitizeLetterDoc(doc(row([250])))?.content[0].content?.[0].content?.[0].attrs, undefined);
});

test('table row height survives draft validation while older rows keep automatic height', () => {
  const cell: LetterNode = { type: 'tableCell', content: [paragraph('Isi')] };
  const letterDoc = doc({
    type: 'table',
    content: [
      { type: 'tableRow', attrs: { height: 51.24 }, content: [cell] },
      { type: 'tableRow', content: [cell] },
      { type: 'tableRow', attrs: { height: -10 }, content: [cell] },
    ],
  });
  const rows = parseLetterDraft({ ...sampleDraft(), letterDoc })?.letterDoc?.content[0].content;
  assert.deepEqual(rows?.map((row) => row.attrs), [{ height: 51.2 }, undefined, undefined]);
});

test('a picture may sit inside a table cell', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const cell: LetterNode = { type: 'tableCell', content: [paragraph('Tanda tangan'), { type: 'image', attrs: { src: png } }] };
  const table: LetterNode = { type: 'table', content: [{ type: 'tableRow', content: [cell] }] };
  assert.deepEqual(sanitizeLetterDoc(doc(table)), doc(table));
});

test('a floating picture keeps its spot; a bad spot puts it back in the text', () => {
  const src = 'data:image/png;base64,iVBORw0KGgo=';
  const keep = sanitizeLetterDoc(doc({ type: 'image', attrs: { src, float: true, x: 20.04, y: 55.55 } }));
  assert.deepEqual(keep?.content[0].attrs, { src, float: true, x: 20, y: 55.6 });
  assert.deepEqual(sanitizeLetterDoc(doc({ type: 'image', attrs: { src, float: true, x: 999, y: 3 } }))?.content[0].attrs, { src });
  assert.deepEqual(sanitizeLetterDoc(doc({ type: 'image', attrs: { src, float: true } }))?.content[0].attrs, { src });
});

test('picture layout: wrapped, behind the text, and turned', () => {
  const src = 'data:image/png;base64,iVBORw0KGgo=';
  const one = (attrs: Record<string, unknown>) => sanitizeLetterDoc(doc({ type: 'image', attrs: { src, ...attrs } }))?.content[0].attrs;
  assert.deepEqual(one({ wrap: true, align: 'right', rotate: 12.34 }), { src, align: 'right', wrap: true, rotate: 12.3 });
  assert.deepEqual(one({ float: true, behind: true, x: 5, y: 9 }), { src, float: true, behind: true, x: 5, y: 9 });
  // Free on the page excludes wrapping; "behind" means nothing for a picture in the text; a full turn is refused.
  assert.deepEqual(one({ float: true, wrap: true, x: 5, y: 9 }), { src, float: true, x: 5, y: 9 });
  assert.deepEqual(one({ behind: true }), { src });
  assert.deepEqual(one({ rotate: 500 }), { src });
});

test('the signature block keeps where it was placed; the right-hand default is not stored', () => {
  const block = (place?: string): LetterNode => ({ type: 'closing', content: [{ type: 'signatureBlock', ...(place ? { attrs: { place } } : {}), content: [paragraph('Kepala,')] }] });
  const placeOf = (letter: LetterDoc | null) => letter?.content[0].content?.[0].attrs?.place;
  assert.equal(placeOf(sanitizeLetterDoc(doc(block('left')))), 'left');
  assert.equal(placeOf(sanitizeLetterDoc(doc(block('full')))), 'full');
  assert.equal(placeOf(sanitizeLetterDoc(doc(block('right')))), undefined);
  assert.equal(placeOf(sanitizeLetterDoc(doc(block('top')))), undefined);
});

test('a stamp or picture placed in the signature, or anywhere a block fits, is accepted', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const image: LetterNode = { type: 'image', attrs: { src: png, width: 25 } };
  const split: LetterNode = {
    type: 'closing',
    content: [
      { type: 'signatureBlock', content: [paragraph('Jombang'), paragraph('Ketua,')] },
      image,
      { type: 'signatureBlock', content: [paragraph('Nama')] },
    ],
  };
  const inBlock: LetterNode = { type: 'closing', content: [{ type: 'signatureBlock', content: [paragraph('Ketua,'), image, paragraph('Nama')] }] };
  assert.deepEqual(sanitizeLetterDoc(doc(split)), doc(split));
  assert.deepEqual(sanitizeLetterDoc(doc(inBlock)), doc(inBlock));
  const cell: LetterNode = { type: 'tableCell', content: [image] };
  assert.ok(sanitizeLetterDoc(doc({ type: 'table', content: [{ type: 'tableRow', content: [cell] }] })));
});

test('anything the editor cannot make is refused', () => {
  const bad = (...content: LetterNode[]) => sanitizeLetterDoc(doc(...content));
  assert.equal(bad({ type: 'script' }), null);
  assert.equal(bad({ type: 'image', attrs: { src: 'https://evil.example/x.png' } }), null);
  assert.equal(bad({ type: 'image', attrs: { src: 'data:image/svg+xml;base64,PHN2Zz4=' } }), null);
  assert.equal(bad({ type: 'image' }), null);
  assert.equal(bad(paragraph('a', undefined, [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])), null);
  assert.equal(bad({ type: 'paragraph', content: [{ type: 'image', attrs: { src: 'data:image/png;base64,AA==' } }] }), null);
  assert.equal(bad({ type: 'labelRow', attrs: { label: 'X', field: 'unknown' } }), null);
  assert.equal(bad({ type: 'labelRow', attrs: { field: 'perihal' } }), null);
  assert.equal(bad({ type: 'labelRow', attrs: { field: 'perihal' }, content: [{ type: 'rowValue' }] }), null);
  assert.equal(bad({ type: 'letterDate', attrs: { value: 'besok' } }), null);
  assert.equal(bad({ type: 'bulletList', content: [] }), null);
  assert.equal(bad({ type: 'table', content: [] }), null);
  assert.equal(bad({ type: 'listItem', content: [paragraph('x')] }), null);
  assert.equal(sanitizeLetterDoc(doc()), null);
  assert.equal(sanitizeLetterDoc({ type: 'paragraph' }), null);
  assert.equal(sanitizeLetterDoc(null), null);
  assert.equal(sanitizeLetterDoc('<p>x</p>'), null);
});

test('settings are limited to known values', () => {
  const [result] = sanitizeLetterDoc(
    doc(paragraph('x', { textAlign: 'javascript:1', indent: 99, firstLine: false, after: 500, field: 'secret' }, [{ type: 'textStyle', attrs: { fontFamily: 'Comic Sans', color: 'red', fontSize: 500 } }])),
  )!.content;
  assert.deepEqual(result, { type: 'paragraph', attrs: { firstLine: false }, content: [{ type: 'text', text: 'x' }] });
});

test('a letter of any length is kept, but too many pictures are refused', () => {
  assert.ok(sanitizeLetterDoc(doc(paragraph('a'.repeat(500000)))));
  const image = (size: number): LetterNode => ({ type: 'image', attrs: { src: `data:image/png;base64,${'A'.repeat(size)}` } });
  assert.ok(sanitizeLetterDoc(doc(image(300000))));
  assert.equal(sanitizeLetterDoc(doc(image(450000))), null);
  assert.equal(sanitizeLetterDoc(doc(image(300000), image(300000), image(10))), null);
  assert.equal(sanitizeLetterDoc(doc(...Array.from({ length: 9000 }, () => paragraph('x')))), null);
});

test('a saved draft keeps its letter, and a bad letter rejects the draft', () => {
  const draft = sampleDraft();
  const letterDoc = buildLetterDoc(draft, { isYapetidu: false });
  assert.deepEqual(parseLetterDraft({ ...draft, letterDoc })?.letterDoc, letterDoc);
  assert.equal(parseLetterDraft({ ...draft, letterDoc: doc({ type: 'script' }) }), null);
  assert.equal(parseLetterDraft(draft)?.letterDoc, undefined);
});

test('outside the editor, an empty paragraph and a closing line break still take a line', () => {
  const br: LetterNode = { type: 'hardBreak' };
  const date: LetterNode = { type: 'letterDate', attrs: { value: '2026-11-26' } };
  const text = (value: string): LetterNode => ({ type: 'text', text: value });
  const input: LetterDoc = {
    type: 'doc',
    content: [
      { type: 'paragraph' },
      { type: 'paragraph', content: [text('a'), br] },
      { type: 'paragraph', content: [text('Jombang, '), date] },
      { type: 'paragraph', content: [text('b\n')] },
      { type: 'labelRow', content: [{ type: 'rowLabel', content: [text('Hal')] }, { type: 'rowSep', content: [text(':')] }, { type: 'rowValue' }] },
      { type: 'closing', content: [{ type: 'signatureBlock', content: [{ type: 'paragraph', content: [text('c')] }, { type: 'signSpace' }] }] },
    ],
  };
  const before = JSON.stringify(input);
  const [empty, trailing, dated, newline, row, closing] = withEditorLineEnds(input).content;
  assert.deepEqual(empty.content, [br]);
  assert.deepEqual(trailing.content, [text('a'), br, br]);
  // A date at the end is not an open line: the editor shows nothing after it.
  assert.deepEqual(dated.content, [text('Jombang, '), date]);
  assert.deepEqual(newline.content, [text('b\n'), br]);
  assert.deepEqual(row.content?.[2].content, [br]);
  assert.deepEqual(closing, input.content[5]);
  assert.equal(JSON.stringify(input), before);
});
