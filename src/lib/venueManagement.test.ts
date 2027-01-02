import assert from 'node:assert/strict';
import test from 'node:test';
import { CLASS_SCHEDULE_UNAVAILABLE, type ClassSession } from './classSchedule';
import { canManageVenues, VENUE_MANAGEMENT_ROLES } from './payroll/roles';
import {
  allowedManagementActions,
  alternativesError,
  alternativeSlots,
  approvalCautions,
  approvalNotifications,
  approvalProblems,
  approvedTogether,
  cancellationNotifications,
  cancellationPatch,
  canManageBooking,
  decidedTogether,
  describeHandoverItem,
  formatBookingHours,
  handoverItems,
  isVenueManagementPath,
  managedStatus,
  managedTab,
  managementNoteError,
  managementRefusal,
  mondayOf,
  parseManagementRequest,
  planHandover,
  rejectionReason,
  resolveRevision,
  revisionOptions,
  revisionPatch,
  sortManagedBookings,
  toManagedBookingViews,
  type ManagementCatalog,
} from './venueManagement';
import { normalizeSimpelBooking, requestSlots, type SimpelBooking } from './venueReservation';

const CATALOG: ManagementCatalog = {
  buildings: [
    {
      id: 'GDG-01',
      nama: 'Gedung Kuliah Bersama A',
      singkatan: 'GKB A',
      lokasi: 'Sektor Tengah',
      ruanganList: [
        { nama: 'Ruang Seminar', tipe: '', kapasitas: 100, lantai: 1, status: 'Tersedia', fasilitasBawaan: ['AC Split (4 unit)', '2x Papan Tulis'] },
        { nama: 'Aula', tipe: '', kapasitas: 300, lantai: 2, status: 'Maintenance', fasilitasBawaan: [] },
      ],
      inventarisList: [{ nama: 'Kursi Lipat', jumlah: 40, kondisi: 'Baik' }],
    },
    { id: 'GDG-02', nama: 'Auditorium', singkatan: 'AUD', lokasi: '', ruanganList: [], inventarisList: [] },
  ],
  equipment: [{ id: 'F-1', nama: 'Mic Wireless', kategori: 'Elektronik', totalStok: 4 }],
};

const CLOCK = { date: '2026-12-24', minutes: 9 * 60 };

function booking(overrides: Partial<SimpelBooking> = {}): SimpelBooking {
  return {
    ...normalizeSimpelBooking('PJM-1', {
      pemohon: 'Himpunan Mahasiswa',
      tipePemohon: 'kemahasiswaan',
      kontak: '0812',
      gedung: 'Gedung Kuliah Bersama A',
      ruangan: 'Ruang Seminar',
      waktu: '2026-12-28',
      jam: '08:00 - 10:00',
      kegiatan: 'Seminar',
      status: 'menunggu_biro_umum',
      fasilitasTambahan: ['2x Mic Wireless'],
      suratName: 'surat.pdf',
    }),
    ...overrides,
  };
}

test('only Super Admin and Kepala SatKer Pekarya manage venue bookings', () => {
  assert.deepEqual([...VENUE_MANAGEMENT_ROLES], ['super_admin', 'satker_head']);
  assert.equal(canManageVenues('satker_head'), true);
  for (const role of ['satker_head_loyalis', 'finance_verifier', 'loyalis_admin', 'honorer', 'loyalis'] as const) {
    assert.equal(canManageVenues(role), false, role);
  }
  assert.equal(canManageVenues({ role: 'loyalis', satkerId: 'fst' }), false, 'a SatKer member is not a Pekarya head');
  assert.equal(canManageVenues(null), false);
  assert.equal(isVenueManagementPath('/dashboard/kelola-reservasi'), true);
  assert.equal(isVenueManagementPath('/dashboard/kelola-reservasi-lain'), false);
});

test('each status offers the actions SIMPEL gives Biro Umum', () => {
  const actions = (status: string, role = 'satker_head', extra: Partial<SimpelBooking> = {}) =>
    allowedManagementActions(booking({ status, ...extra }), role, CLOCK);
  assert.deepEqual(actions('menunggu_biro_umum'), ['approve', 'reject', 'request-revision']);
  assert.deepEqual(actions('direvisi_mhs'), ['approve', 'reject']);
  assert.deepEqual(actions('menunggu_konfirmasi_mhs'), []);
  assert.deepEqual(actions('menunggu_konfirmasi_mhs', 'satker_head', { source: 'tamu' }), ['reject', 'confirm-revision']);
  assert.deepEqual(actions('menunggu_biro_umum', 'satker_head', { source: 'tamu' }), ['approve', 'reject', 'request-revision']);
  assert.deepEqual(actions('disetujui'), ['cancel', 'handover']);
  assert.deepEqual(actions('disetujui', 'satker_head', { fasilitasDiserahkan: ['2x Mic Wireless'] }), ['handover']);
  assert.deepEqual(actions('disetujui', 'satker_head', { serahTerimaSelesai: true }), []);
  for (const status of ['ditolak', 'selesai', 'dikembalikan']) assert.deepEqual(actions(status), [], status);
});

test('a student request at BAK is only Super Admin’s to decide', () => {
  const atBak = booking({ status: 'menunggu_bak' });
  assert.deepEqual(allowedManagementActions(atBak, 'satker_head', CLOCK), []);
  assert.deepEqual(allowedManagementActions(atBak, 'super_admin', CLOCK), ['validate', 'reject']);
  assert.match(managementRefusal(atBak, 'approve', CLOCK), /validasi BAK/);
});

test('hours that have passed can be refused but not approved, cancelled or handed over', () => {
  const yesterday = { waktu: '2026-12-23' };
  assert.deepEqual(allowedManagementActions(booking(yesterday), 'satker_head', CLOCK), ['reject']);
  assert.deepEqual(allowedManagementActions(booking({ ...yesterday, status: 'disetujui' }), 'satker_head', CLOCK), []);
  const today = booking({ waktu: CLOCK.date, jam: '08:00 - 10:00' });
  assert.equal(canManageBooking(today, 'approve', 'satker_head', CLOCK), true, 'still running');
  assert.equal(canManageBooking(today, 'approve', 'satker_head', { ...CLOCK, minutes: 600 }), false, 'over at 10:00');
  assert.match(managementRefusal(booking(yesterday), 'approve', CLOCK), /sudah lewat/);
});

test('a refusal names what happened in the meantime', () => {
  assert.match(managementRefusal(booking({ status: 'disetujui' }), 'approve', CLOCK), /disetujui/);
  assert.match(
    managementRefusal(booking({ status: 'disetujui', fasilitasDiserahkan: ['x'] }), 'cancel', CLOCK),
    /Penyerahan sudah dimulai/,
  );
  assert.match(managementRefusal(booking({ status: 'ditolak', cancelledBy: 'pemohon' }), 'approve', CLOCK), /dibatalkan/);
});

test('tabs and status words follow SIMPEL', () => {
  assert.equal(managedTab(booking(), CLOCK), 'menunggu');
  assert.equal(managedTab(booking({ status: 'disetujui' }), CLOCK), 'disetujui');
  assert.equal(managedTab(booking({ status: 'disetujui', waktu: '2026-12-23' }), CLOCK), 'selesai');
  assert.equal(
    managedTab(booking({ status: 'disetujui', waktu: '2026-12-23', sakuGroupDates: ['2026-12-23', '2026-12-25'] }), CLOCK),
    'disetujui',
    'a series ends on its last day',
  );
  assert.equal(managedTab(booking({ status: 'ditolak' }), CLOCK), 'ditolak');
  assert.equal(managedStatus(booking({ status: 'ditolak', cancelledBy: 'biro_umum' }), CLOCK).label, 'Dibatalkan');
  const handover = (extra: Partial<SimpelBooking>) => managedStatus(booking({ status: 'disetujui', ...extra }), CLOCK).detail;
  assert.equal(handover({}), 'Menunggu penyerahan');
  assert.equal(handover({ fasilitasDiserahkan: ['2x Mic Wireless'] }), 'Sebagian diserahkan');
  assert.equal(handover({ serahTerimaSelesai: true }), 'Fasilitas diserahkan');
});

test('approval is blocked by an approved clash, not by another pending request', () => {
  const rival = (overrides: Partial<SimpelBooking>) => booking({ id: 'PJM-2', kegiatan: 'Rapat', fasilitasTambahan: [], ...overrides });
  assert.deepEqual(approvalProblems(booking(), CATALOG, [booking()], CLOCK), [], 'never clashes with itself');
  assert.deepEqual(approvalProblems(booking(), CATALOG, [rival({})], CLOCK), []);
  assert.match(approvalCautions(booking(), CATALOG, [booking(), rival({})])[0], /Rapat/);

  const approved = approvalProblems(booking(), CATALOG, [rival({ status: 'disetujui', jam: '09:00 - 11:00' })], CLOCK);
  assert.equal(approved[0].short, 'Ruangan bentrok');
  assert.match(approved[0].message, /Rapat \(09:00 - 11:00\)/);
  assert.deepEqual(approvalProblems(booking(), CATALOG, [rival({ status: 'disetujui', jam: '10:00 - 11:00' })], CLOCK), []);
});

test('a whole-building booking clashes with every room in it, both ways', () => {
  const whole = booking({ id: 'PJM-2', ruangan: '-', status: 'disetujui', fasilitasTambahan: [] });
  assert.equal(approvalProblems(booking(), CATALOG, [whole], CLOCK)[0]?.short, 'Ruangan bentrok');
  const roomTaken = booking({ id: 'PJM-3', status: 'disetujui', fasilitasTambahan: [] });
  assert.equal(approvalProblems(booking({ ruangan: '' }), CATALOG, [roomTaken], CLOCK)[0]?.short, 'Gedung bentrok');
  assert.deepEqual(
    approvalProblems(booking(), CATALOG, [{ ...whole, gedung: 'Auditorium' }], CLOCK),
    [],
    'another building is free',
  );
});

test('approval is blocked when equipment is out, and warns about a room under repair', () => {
  const elsewhere = booking({ id: 'PJM-2', gedung: 'Auditorium', ruangan: '-', status: 'disetujui', fasilitasTambahan: ['3x Mic Wireless'] });
  const [problem] = approvalProblems(booking(), CATALOG, [elsewhere], CLOCK);
  assert.equal(problem.short, 'Stok kurang');
  assert.match(problem.message, /Mic Wireless \(sisa 1, diminta 2\)/);
  assert.deepEqual(approvalCautions(booking({ ruangan: 'Aula' }), CATALOG, []), ['Ruangan ini sedang dalam perawatan.']);
});

test('slots approved together count as approved for each other', () => {
  const slots = [
    booking({ id: 'A' }),
    booking({ id: 'B', gedung: 'Auditorium', ruangan: '-', fasilitasTambahan: ['3x Mic Wireless'] }),
    booking({ id: 'C', waktu: '2026-12-29' }),
  ];
  const problems = (ids: string[]) => slots.map((slot) =>
    approvalProblems(slot, CATALOG, approvedTogether(slots, ids), CLOCK).map((problem) => problem.short));
  assert.deepEqual(problems(['A']), [[], ['Stok kurang'], []], 'A alone leaves two microphones');
  assert.deepEqual(problems(['A', 'B', 'C']), [['Stok kurang'], ['Stok kurang'], []]);
  assert.equal(slots[0].status, 'menunggu_biro_umum', 'only a copy is marked');
});

test('other free hours skip taken slots, start after today, and are re-checked', () => {
  const taken = booking({ id: 'PJM-2', waktu: '2026-12-29', jam: '08:00 - 12:00' });
  const slots = alternativeSlots(booking(), CATALOG.buildings, [booking(), taken], CLOCK);
  assert.equal(slots.length, 5);
  assert.deepEqual(slots[0], { waktu: '2026-12-29', jam: '13:00 - 15:00' });
  const late = alternativeSlots(booking({ waktu: '2026-12-01' }), CATALOG.buildings, [], CLOCK);
  assert.equal(late[0].waktu, '2026-12-25', 'never in the past');

  const check = (offered: { waktu: string; jam: string }[]) =>
    alternativesError(booking(), offered, CATALOG.buildings, [taken], CLOCK);
  assert.equal(check([slots[0]]), null);
  assert.match(check([{ waktu: '2026-12-29', jam: '08:00 - 10:00' }])!, /baru saja terisi/);
  assert.match(check([{ waktu: '2027-03-01', jam: '08:00 - 10:00' }])!, /tidak valid/);
  assert.match(check([{ waktu: '2026-12-29', jam: '<b>' }])!, /tidak valid/);
  assert.equal(
    rejectionReason('Ruangan bentrok.', [slots[0]]),
    'Ruangan bentrok.\n\nTawaran Jadwal Alternatif:\n- 2026-12-29 @ 13:00 - 15:00 WIB',
  );
});

test('handover lists the same strings SIMPEL compares', () => {
  assert.deepEqual(handoverItems(booking(), CATALOG.buildings), [
    '2x Mic Wireless',
    '1x AC Split (4 unit) (Bawaan Ruangan)',
    '2x Papan Tulis (Bawaan Ruangan)',
  ]);
  assert.deepEqual(
    handoverItems(booking({ fasilitasTambahan: ['1x papan tulis'] }), CATALOG.buildings),
    ['1x papan tulis', '1x AC Split (4 unit) (Bawaan Ruangan)'],
    'a requested fixture is listed once',
  );
  const hall = booking({ gedung: 'Auditorium', ruangan: '-', fasilitasTambahan: [] });
  assert.deepEqual(handoverItems(hall, CATALOG.buildings), ['1x Akses Kunci Ruangan -']);
  assert.deepEqual(describeHandoverItem('1x Akses Kunci Ruangan -', hall), { name: 'Kunci Auditorium', qty: 1, builtIn: false });
  assert.deepEqual(describeHandoverItem('2x Papan Tulis (Bawaan Ruangan)', booking()), { name: 'Papan Tulis', qty: 2, builtIn: true });
});

test('a booking for several rooms gets the fixtures and warnings of each', () => {
  const courts: ManagementCatalog = {
    ...CATALOG,
    buildings: [{
      ...CATALOG.buildings[0],
      ruanganList: [
        { nama: 'Lapangan 1', tipe: 'Lapangan', kapasitas: 10, lantai: 1, status: 'Tersedia', fasilitasBawaan: ['Net (1)', '2x Bangku'] },
        { nama: 'Lapangan 2', tipe: 'Lapangan', kapasitas: 10, lantai: 1, status: 'Maintenance', fasilitasBawaan: ['Net (1)', '2x Bangku', 'Mic Wireless'] },
        { nama: 'Aula, Lantai 2', tipe: 'Aula', kapasitas: 10, lantai: 2, status: 'Tersedia', fasilitasBawaan: ['Papan Tulis'] },
      ],
    }],
  };
  const both = booking({ ruangan: 'Lapangan 1, Lapangan 2', fasilitasTambahan: [] });
  assert.deepEqual(handoverItems(both, courts.buildings), [
    '1x Net (2) (Bawaan Ruangan)',
    '4x Bangku (Bawaan Ruangan)',
    '1x Mic Wireless (1) (Bawaan Ruangan)',
  ], 'the strings SIMPEL writes');
  assert.deepEqual(approvalCautions(both, courts, []), ['Lapangan 2 sedang dalam perawatan.']);
  assert.deepEqual(
    approvalProblems({ ...both, fasilitasTambahan: ['9x Mic Wireless'] }, courts, [], CLOCK), [], 'built into one of the rooms',
  );
  assert.deepEqual(
    handoverItems(booking({ ruangan: 'Aula, Lantai 2', fasilitasTambahan: [] }), courts.buildings),
    ['1x Papan Tulis (Bawaan Ruangan)'],
    'a comma can be part of one room’s name',
  );
});

test('a handover can be saved halfway and finishes only when complete', () => {
  const approved = booking({ status: 'disetujui' });
  const items = handoverItems(approved, CATALOG.buildings);
  assert.deepEqual(planHandover(approved, CATALOG.buildings, [items[0]], false), {
    ok: true, patch: { fasilitasDiserahkan: [items[0]] }, completed: false,
  });
  assert.equal(planHandover(approved, CATALOG.buildings, [], false).ok, false);
  assert.equal(planHandover(approved, CATALOG.buildings, [items[0]], true).ok, false, 'items missing');
  assert.equal(planHandover(approved, CATALOG.buildings, ['9x Proyektor'], false).ok, false, 'not on the list');
  const halfway = { ...approved, fasilitasDiserahkan: [items[0]] };
  assert.deepEqual(planHandover(halfway, CATALOG.buildings, items.slice(1), true), {
    ok: true, patch: { fasilitasDiserahkan: items, serahTerimaSelesai: true }, completed: true,
  });
});

test('a revision keeps to known equipment and remembers the first request', () => {
  assert.deepEqual(revisionOptions(booking(), CATALOG), ['Mic Wireless', 'Kursi Lipat']);
  assert.deepEqual(resolveRevision(booking(), CATALOG, [{ name: 'kursi lipat', qty: 20 }]), {
    ok: true, fasilitas: ['20x Kursi Lipat'],
  });
  assert.deepEqual(resolveRevision(booking(), CATALOG, []), { ok: true, fasilitas: [] });
  assert.equal(resolveRevision(booking(), CATALOG, [{ name: 'Helikopter', qty: 1 }]).ok, false);
  assert.equal(resolveRevision(booking(), CATALOG, [{ name: 'Kursi Lipat', qty: 0 }]).ok, false);
  assert.equal(resolveRevision(booking(), CATALOG, [{ name: 'Kursi Lipat', qty: 1 }, { name: 'KURSI LIPAT', qty: 1 }]).ok, false);

  const patch = revisionPatch(booking(), 'Mic tersisa satu.', ['1x Mic Wireless']);
  assert.deepEqual(patch.fasilitasOriginal, ['2x Mic Wireless']);
  assert.equal(patch.status, 'menunggu_konfirmasi_mhs');
  assert.deepEqual(
    revisionPatch(booking({ fasilitasOriginal: ['5x Mic Wireless'] }), 'x', []).fasilitasOriginal,
    ['5x Mic Wireless'],
  );
});

test('notes: needed when something goes back to the applicant, never with markup', () => {
  assert.equal(managementNoteError('approve', ''), null);
  assert.equal(managementNoteError('handover', ''), null);
  for (const action of ['reject', 'request-revision', 'cancel'] as const) {
    assert.match(managementNoteError(action, '')!, /wajib diisi/, action);
  }
  assert.match(managementNoteError('approve', '<img src=x>')!, /tidak boleh memuat/);
  assert.match(managementNoteError('reject', 'x'.repeat(501))!, /maksimal 500/);
});

test('cancelling marks who did it, and one notice lists every slot', () => {
  assert.deepEqual(cancellationPatch('Gedung direnovasi', '2026-12-24T02:00:00.000Z', false), {
    status: 'ditolak',
    alasanPenolakan: 'Dibatalkan oleh Biro Umum: Gedung direnovasi',
    cancelledBy: 'biro_umum',
    cancelledAt: '2026-12-24T02:00:00.000Z',
  });
  assert.match(String(cancellationPatch('x', '', true).alasanPenolakan), /^Dibatalkan bersama rangkaian/);
  const actor = { uid: 'u', name: 'Kepala', role: 'satker_head', email: null };
  const drafts = cancellationNotifications(
    [
      booking({ createdByEmail: 'ketua@unipdu.ac.id' }),
      booking({ id: 'PJM-2', waktu: '2026-12-29', gedung: 'Auditorium', ruangan: '-', createdByEmail: 'ketua@unipdu.ac.id' }),
    ],
    actor,
    'x',
  );
  assert.deepEqual(drafts.map((draft) => draft.to), ['ketua@unipdu.ac.id', 'maintenance@unipdu.ac.id', 'biroumum@unipdu.ac.id']);
  for (const { subject, bodyHtml } of drafts) {
    assert.match(subject, /PJM-1 \(\+ 1 jadwal lainnya\)/);
    assert.match(bodyHtml, /2026-12-28 \(08:00 - 10:00 WIB\), Gedung Kuliah Bersama A - Ruang Seminar/);
    assert.match(bodyHtml, /2026-12-29 \(08:00 - 10:00 WIB\), Auditorium/);
  }
});

test('notifications reach the applicant, Pekarya and Biro Umum, escaped', () => {
  const actor = { uid: 'u', name: 'Kepala <b>', role: 'satker_head', email: null };
  const drafts = approvalNotifications([booking({ createdByEmail: 'ketua@unipdu.ac.id' })], actor, '');
  assert.deepEqual(drafts.map((draft) => draft.to), [
    'ketua@unipdu.ac.id', 'maintenance@unipdu.ac.id', 'biroumum@unipdu.ac.id',
  ]);
  assert.ok(drafts[2].bodyHtml.includes('Kepala &lt;b&gt;'));
  assert.deepEqual(
    approvalNotifications([booking()], actor, '').map((draft) => draft.to),
    ['maintenance@unipdu.ac.id', 'biroumum@unipdu.ac.id'],
    'without an account there is no inbox to write to',
  );
});

test('the request body is read defensively', () => {
  assert.deepEqual(parseManagementRequest(null), {
    bookingId: '', note: '', alternatives: [], revision: [], wholeRequest: false, handedOver: [], completeHandover: false,
  });
  const parsed = parseManagementRequest({
    bookingId: ' PJM-1 ', note: ' ok ', revision: [{ name: 'Kursi', qty: '3' }, 5], handedOver: ['a', 1], wholeRequest: 'yes',
  });
  assert.deepEqual([parsed.bookingId, parsed.note, parsed.wholeRequest], ['PJM-1', 'ok', false]);
  assert.equal(parseManagementRequest({ wholeRequest: true }).wholeRequest, true);
  assert.equal(parseManagementRequest({ cancelSeries: true }).wholeRequest, true, 'from a page opened before the new name');
  assert.deepEqual(parsed.handedOver, ['a']);
  assert.equal(parsed.revision[0].qty, 3);
});

test('the page gets problems, other hours and the slots of a request worked out', () => {
  const day = (index: number, overrides: Partial<SimpelBooking> = {}) => booking({
    id: `S-${index}`, waktu: `2026-12-${28 + index}`, status: 'disetujui', fasilitasTambahan: [], ruangan: 'Aula',
    sakuGroupId: 'G', sakuGroupIndex: index + 1, sakuGroupTotal: 3, sakuGroupDates: ['2026-12-28', '2026-12-29', '2026-12-30'], ...overrides,
  });
  const views = toManagedBookingViews(
    [booking(), day(0), day(1), day(2, { serahTerimaSelesai: true })],
    CATALOG,
    'satker_head',
    CLOCK,
  );
  const [pending, first, , handedOver] = views;
  assert.deepEqual(pending.problems, []);
  assert.equal(pending.alternatives.length, 5);
  assert.equal(pending.suratName, 'surat.pdf');
  assert.deepEqual([pending.requestId, pending.slotCaption, pending.lokasi], ['PJM-1', '', 'Sektor Tengah']);
  assert.deepEqual([handedOver.requestId, handedOver.slotCaption], ['S-0', 'hari 3/3']);
  const request = requestSlots(views, handedOver);
  assert.deepEqual(request.map(({ id }) => id), ['S-0', 'S-1', 'S-2']);
  assert.deepEqual(decidedTogether(request, 'cancel').map(({ id }) => id), ['S-0', 'S-1'], 'the handed-over day stays');
  assert.deepEqual(decidedTogether(request, 'handover'), [], 'keys are handed over per place and date');
  assert.deepEqual(requestSlots(views, pending), [pending]);
  assert.deepEqual(first.alternatives, []);
  assert.equal(first.handover.waiting, true);
  assert.equal(handedOver.handover.waiting, false);
  assert.deepEqual(sortManagedBookings(views, 'latest').map((view) => view.id), ['S-2', 'S-1', 'S-0', 'PJM-1']);
});

test('a class in SIAKAD blocks the approval, flags an approved booking and is skipped in other hours', () => {
  // Every day of the week, 09:00–11:30, in the room the booking asks for.
  const classes: ClassSession[] = Array.from({ length: 7 }, (_, day) => ({
    buildingId: 'GDG-01', room: 'ruang seminar', type: 'kuliah', day, from: '2026-09-01', until: '2027-01-31',
    start: '09:00', end: '11:30', name: 'Statistika (A)',
  }));
  const approved = booking({ id: 'PJM-2', waktu: '2027-01-05', status: 'disetujui' });
  const past = booking({ id: 'PJM-3', waktu: '2026-12-01', status: 'disetujui' });
  const [pending, clashing, over] = toManagedBookingViews([booking(), approved, past], CATALOG, 'satker_head', CLOCK, classes);
  assert.deepEqual(pending.problems, [
    { short: 'Ada kuliah', message: 'Ruangan bentrok dengan jadwal SIAKAD: Kuliah Statistika (A) (09:00 - 11:30).' },
  ]);
  assert.deepEqual(clashing.problems.map((problem) => problem.short), ['Ada kuliah']);
  assert.deepEqual(over.problems, []);
  assert.ok(pending.alternatives.length > 0);
  assert.ok(pending.alternatives.every((slot) => !['08:00 - 10:00', '10:00 - 12:00'].includes(slot.jam)));

  const [unchecked] = toManagedBookingViews([booking()], CATALOG, 'satker_head', CLOCK, null);
  assert.deepEqual(unchecked.problems, [], 'an unanswered SIAKAD does not block');
  assert.ok(unchecked.cautions.includes(CLASS_SCHEDULE_UNAVAILABLE));
});

test('hours and weeks for display', () => {
  assert.equal(formatBookingHours('08:00 - 10:00'), '08:00–10:00 WIB');
  assert.equal(formatBookingHours('07:30 - 11:45 WIB'), '07:30–11:45 WIB');
  assert.equal(formatBookingHours(''), 'Jam tidak tercatat');
  assert.equal(mondayOf('2026-12-24'), '2026-12-21');
  assert.equal(mondayOf('2026-12-27'), '2026-12-21', 'Sunday closes the week');
  assert.equal(mondayOf('2026-12-28'), '2026-12-28');
  assert.equal(mondayOf('2027-01-01'), '2026-12-28');
});
