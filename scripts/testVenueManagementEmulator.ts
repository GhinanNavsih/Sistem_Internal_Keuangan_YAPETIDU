/**
 * Kelola Reservasi against the Firestore emulator ONLY: the approval,
 * rejection, revision, cancellation and handover transactions on a local
 * stand-in for SIMPEL's database.
 * Never run against SIMPEL: `npm run test:venue-management:integration`.
 */
import assert from 'node:assert/strict';

const PROJECT = 'demo-venue-management';

async function main() {
  if (
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== PROJECT ||
    !/^(127\.0\.0\.1|localhost):8188$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')
  ) {
    throw new Error('Refusing to run outside the Firestore emulator.');
  }

  // The functions take the database handle, so the emulator's own project stands in for SIMPEL.
  const { adminDb: db } = await import('../src/lib/firebase-admin');
  const { listManagedBookings, performManagementAction } = await import('../src/lib/server/venueManagement');
  const { createReservation, readBookingSurat } = await import('../src/lib/server/venueReservations');
  const { listReturnInspections } = await import('../src/lib/server/venueInspections');
  const { parseManagementRequest } = await import('../src/lib/venueManagement');
  const { parseReservationRequest } = await import('../src/lib/venueReservation');
  const { HttpError } = await import('../src/lib/server/auth');
  type Action = Parameters<typeof performManagementAction>[2];

  const now = new Date('2026-12-24T02:00:00Z');
  const head = { uid: 'head-1', name: 'Kepala Pekarya', role: 'satker_head', email: 'kepala@example.test' };
  const act = (action: Action, body: Record<string, unknown>, actor = head) =>
    performManagementAction(db, actor, action, parseManagementRequest(body), now);
  const refused = (status: number, pattern?: RegExp) => (error: unknown) =>
    error instanceof HttpError && error.status === status && (!pattern || pattern.test(error.message));
  const read = async (id: string) => (await db.doc(`simpel_bookings/${id}`).get()).data()!;
  const mailTo = async (id: string) =>
    (await db.collection('simpel_emails').get()).docs
      .map((document) => document.data())
      .filter((mail) => mail.subject.includes(id))
      .map((mail) => mail.to)
      .sort();

  await db.doc('simpel_gedung/GDG-03').set({
    nama: 'Gedung Kuliah Kampus Utama',
    singkatan: 'GKB',
    ruanganList: [
      { nama: 'Aula Kecil', status: 'Tersedia', fasilitasBawaan: [] },
      { nama: 'Theater Room', status: 'Tersedia', fasilitasBawaan: ['AC Split (4 unit)'] },
    ],
    inventarisList: [{ nama: 'Kursi Lipat', jumlah: 40, kondisi: 'Baik' }],
  });
  await db.doc('simpel_fasilitas/FAS-1').set({ nama: 'Mic Wireless', kategori: 'Elektronik', totalStok: 4 });

  const base = {
    pemohon: 'Himpunan Mahasiswa',
    tipePemohon: 'kemahasiswaan',
    kontak: '081234567890',
    gedung: 'Gedung Kuliah Kampus Utama',
    ruangan: 'Theater Room',
    waktu: '2026-12-28',
    jam: '08:00 - 10:00',
    kegiatan: 'Seminar',
    status: 'menunggu_biro_umum',
    createdByEmail: 'ketua@example.test',
    fasilitasTambahan: ['2x Mic Wireless'],
    suratName: 'surat.pdf',
    suratBase64: `data:application/pdf;base64,${'A'.repeat(200_000)}`,
    fieldFromSimpel: 'keep me',
  };
  const seed = (id: string, extra: Record<string, unknown> = {}) => db.doc(`simpel_bookings/${id}`).set({ id, ...base, ...extra });
  await seed('PJM-1');
  await seed('PJM-2', { kegiatan: 'Rapat' });
  await seed('PJM-3', { waktu: '2026-12-29' });
  await seed('PJM-4', { waktu: '2026-12-30' });
  await seed('PJM-BAK', { waktu: '2027-01-04', status: 'menunggu_bak' });
  const series = { status: 'disetujui', sakuGroupId: 'GRP', sakuGroupTotal: 3, sakuGroupDates: ['2027-01-10', '2027-01-11', '2027-01-12'], source: 'saku', sakuUid: 'other' };
  await seed('S-1', { ...series, waktu: '2027-01-10', sakuGroupIndex: 1 });
  await seed('S-2', { ...series, waktu: '2027-01-11', sakuGroupIndex: 2 });
  await seed('S-3', { ...series, waktu: '2027-01-12', sakuGroupIndex: 3, serahTerimaSelesai: true });

  // 1. The list covers every booking, not just SAKU's, without the letters.
  const listed = await listManagedBookings(db, 'satker_head', now);
  assert.equal(listed.bookings.length, 8);
  assert.ok(JSON.stringify(listed).length < 40_000, 'letters stay out of the list');
  assert.equal((await readBookingSurat(db, 'PJM-1')).surat.files[0].name, 'surat.pdf');

  // 2. Two requests for the same room and hours: approving both at once lets one through.
  const race = await Promise.allSettled([act('approve', { bookingId: 'PJM-1' }), act('approve', { bookingId: 'PJM-2' })]);
  assert.deepEqual(race.map((entry) => entry.status).sort(), ['fulfilled', 'rejected']);
  const [winner, loser] = race[0].status === 'fulfilled' ? ['PJM-1', 'PJM-2'] : ['PJM-2', 'PJM-1'];
  assert.equal((await read(winner)).status, 'disetujui');
  assert.equal((await read(winner)).fieldFromSimpel, 'keep me');
  assert.equal((await read(winner)).suratBase64.length, base.suratBase64.length, 'the letter survives');
  assert.equal((await read(loser)).status, 'menunggu_biro_umum');
  assert.deepEqual(await mailTo(winner), ['biroumum@unipdu.ac.id', 'ketua@example.test', 'maintenance@unipdu.ac.id']);
  assert.deepEqual(await mailTo(loser), [], 'a refused approval tells nobody');
  await assert.rejects(act('approve', { bookingId: loser }), refused(409, /sudah dipakai/));
  await assert.rejects(act('approve', { bookingId: winner }), refused(409, /sudah berubah/));

  // 3. A new SAKU reservation and an approval for the same slot: again only one.
  const bookSameSlot = () =>
    createReservation(
      db,
      { uid: 'head-1', role: 'satker_head', email: null, displayName: 'Kepala Pekarya' },
      parseReservationRequest({
        gedungId: 'GDG-03', ruangan: 'Theater Room', waktu: '2026-12-29', jamMulai: '09:00', jamSelesai: '11:00',
        kegiatan: 'Rapat Pekarya', pemohon: 'SatKer Pekarya', kontak: '081234567890', equipment: [],
      }),
      now,
    );
  await assert.rejects(bookSameSlot(), refused(409), 'a pending request holds the room');

  // 4. Rejecting offers only hours that are still free.
  await assert.rejects(act('reject', { bookingId: loser }), refused(400, /wajib diisi/));
  await assert.rejects(
    act('reject', { bookingId: loser, note: 'Bentrok.', alternatives: [{ waktu: '2026-12-29', jam: '08:00 - 10:00' }] }),
    refused(409, /baru saja terisi/),
  );
  await act('reject', { bookingId: loser, note: 'Bentrok.', alternatives: [{ waktu: '2026-12-29', jam: '13:00 - 15:00' }] });
  assert.equal((await read(loser)).status, 'ditolak');
  assert.equal((await read(loser)).alasanPenolakan, 'Bentrok.\n\nTawaran Jadwal Alternatif:\n- 2026-12-29 @ 13:00 - 15:00 WIB');

  // 5. Revision, the applicant's confirmation in SIMPEL, then the approval.
  await act('request-revision', { bookingId: 'PJM-3', note: 'Mic tersisa satu.', revision: [{ name: 'Mic Wireless', qty: 1 }] });
  const revised = await read('PJM-3');
  assert.deepEqual(
    [revised.status, revised.catatanRevisi, revised.fasilitasTambahan, revised.fasilitasOriginal],
    ['menunggu_konfirmasi_mhs', 'Mic tersisa satu.', ['1x Mic Wireless'], ['2x Mic Wireless']],
  );
  await assert.rejects(act('approve', { bookingId: 'PJM-3' }), refused(409));
  await db.doc('simpel_bookings/PJM-3').update({ status: 'direvisi_mhs' });
  await act('approve', { bookingId: 'PJM-3', note: 'Siap.' });
  assert.equal((await read('PJM-3')).status, 'disetujui');

  // 6. BAK's step stays with Super Admin.
  await assert.rejects(act('validate', { bookingId: 'PJM-BAK' }), refused(409, /BAK|berubah/));
  await assert.rejects(act('approve', { bookingId: 'PJM-BAK' }), refused(409, /BAK/));
  await act('validate', { bookingId: 'PJM-BAK' }, { ...head, uid: 'admin', role: 'super_admin' });
  assert.equal((await read('PJM-BAK')).status, 'menunggu_biro_umum');

  // 7. Handover: saved halfway, finished once everything is out, then shown to the return check.
  const before = (await listReturnInspections(db, now)).find((entry) => entry.id === winner);
  assert.equal(before?.stage, 'belum_diserahkan');
  await act('handover', { bookingId: winner, handedOver: ['2x Mic Wireless'] });
  assert.deepEqual((await read(winner)).fasilitasDiserahkan, ['2x Mic Wireless']);
  await assert.rejects(act('cancel', { bookingId: winner, note: 'x' }), refused(409, /Penyerahan sudah dimulai/));
  await assert.rejects(act('handover', { bookingId: winner, completeHandover: true }), refused(409, /belum diserahkan/));
  const finished = await act('handover', {
    bookingId: winner, handedOver: ['1x AC Split (4 unit) (Bawaan Ruangan)'], completeHandover: true,
  });
  assert.equal(finished.handoverCompleted, true);
  assert.equal((await read(winner)).serahTerimaSelesai, true);
  const after = (await listReturnInspections(db, now)).find((entry) => entry.id === winner);
  assert.equal(after?.stage, 'sudah_diserahkan');
  assert.deepEqual(after?.checklist.mobile.map((item) => [item.name, item.borrowedQty]), [['Mic Wireless', 2]]);

  // 8. Cancelling a series frees every day not handed over yet, and only those.
  const cancelled = await act('cancel', { bookingId: 'S-1', note: 'Gedung direnovasi', cancelSeries: true });
  assert.deepEqual([...cancelled.changedIds].sort(), ['S-1', 'S-2']);
  assert.equal((await read('S-1')).alasanPenolakan, 'Dibatalkan oleh Biro Umum: Gedung direnovasi');
  assert.match((await read('S-2')).alasanPenolakan, /^Dibatalkan bersama rangkaian/);
  assert.equal((await read('S-3')).status, 'disetujui');

  // 9. A class in SIAKAD refuses an approval and a new reservation; no answer from SIAKAD stops neither.
  await seed('PJM-5', { waktu: '2027-01-06', fasilitasTambahan: [] });
  const lecture = {
    buildingId: 'GDG-03', room: 'theater room', type: 'kuliah', day: 3, from: '2026-09-01', until: '2027-01-31',
    start: '09:00', end: '10:30', name: 'Statistika (A)',
  };
  const asked: string[][] = [];
  const withClass = async (from: string, until: string) => { asked.push([from, until]); return [lecture]; };
  const siakadDown = async () => null;
  const decide = (action: Action, body: Record<string, unknown>, loader: typeof withClass | typeof siakadDown) =>
    performManagementAction(db, head, action, parseManagementRequest({ bookingId: 'PJM-5', ...body }), now, loader);
  const book = (waktu: string, loader: typeof withClass | typeof siakadDown) =>
    createReservation(
      db,
      { uid: 'head-1', role: 'satker_head', email: null, displayName: 'Kepala Pekarya' },
      parseReservationRequest({
        gedungId: 'GDG-03', ruangan: 'Theater Room', waktu, jamMulai: '10:00', jamSelesai: '11:00',
        kegiatan: 'Rapat', pemohon: 'SatKer Pekarya', kontak: '081234567890', equipment: [],
      }),
      now,
      loader,
    );
  await assert.rejects(decide('approve', {}, withClass), refused(409, /jadwal SIAKAD: Kuliah Statistika/));
  await assert.rejects(
    decide('reject', { note: 'Ada kuliah.', alternatives: [{ waktu: '2027-01-13', jam: '08:00 - 10:00' }] }, withClass),
    refused(409, /baru saja terisi/),
  );
  assert.equal((await read('PJM-5')).status, 'menunggu_biro_umum');
  await assert.rejects(book('2027-01-13', withClass), refused(409, /dipakai kuliah pada 2027-01-13/));
  assert.deepEqual(asked.at(-1), ['2027-01-13', '2027-01-13']);
  assert.equal((await book('2027-01-14', withClass)).length, 1, 'another weekday is free');
  assert.equal((await book('2027-01-13', siakadDown)).length, 1);
  await decide('approve', {}, siakadDown);
  assert.equal((await read('PJM-5')).status, 'disetujui');

  // 10. A request from SIMPEL's public page (/ajukan), stored exactly as its /api/pengajuan does: nobody can
  // answer a revision in SIMPEL, so the head records the answer, and no notice goes to an applicant's inbox.
  const guest = {
    tipePemohon: 'pihak_luar', pemohon: 'PT Contoh', source: 'tamu', createdByEmail: null, paketAcara: null, budget: null,
    suratName: null, suratBase64: null,
  };
  await seed('PJM-SIM-TAMU', { ...guest, waktu: '2027-01-20' });
  await seed('PJM-SIM-TOLAK', { ...guest, waktu: '2027-01-21' });
  for (const bookingId of ['PJM-SIM-TAMU', 'PJM-SIM-TOLAK']) {
    await assert.rejects(act('confirm-revision', { bookingId }), refused(409), 'nothing to confirm yet');
    await act('request-revision', { bookingId, note: 'Mic tersisa satu.', revision: [{ name: 'Mic Wireless', qty: 1 }] });
    await assert.rejects(act('approve', { bookingId }), refused(409));
  }
  const waiting = (await listManagedBookings(db, 'satker_head', now)).bookings.find((entry) => entry.id === 'PJM-SIM-TAMU');
  assert.deepEqual([waiting?.guest, waiting?.actions], [true, ['reject', 'confirm-revision']]);
  await act('confirm-revision', { bookingId: 'PJM-SIM-TAMU' });
  assert.equal((await read('PJM-SIM-TAMU')).status, 'direvisi_mhs');
  await act('approve', { bookingId: 'PJM-SIM-TAMU' });
  assert.equal((await read('PJM-SIM-TAMU')).status, 'disetujui');
  await act('reject', { bookingId: 'PJM-SIM-TOLAK', note: 'Pemohon batal.' });
  assert.equal((await read('PJM-SIM-TOLAK')).status, 'ditolak');
  assert.deepEqual([...new Set(await mailTo('PJM-SIM-TAMU'))], ['biroumum@unipdu.ac.id', 'maintenance@unipdu.ac.id']);

  // Someone with an account still confirms in SIMPEL themselves.
  await seed('PJM-AKUN', { waktu: '2027-01-22', status: 'menunggu_konfirmasi_mhs' });
  await assert.rejects(act('confirm-revision', { bookingId: 'PJM-AKUN' }), refused(409));

  await assert.rejects(act('approve', { bookingId: 'tidak-ada' }), refused(404));
  await assert.rejects(act('approve', { bookingId: '../x' }), refused(400));

  console.log('Venue management emulator test passed.');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
