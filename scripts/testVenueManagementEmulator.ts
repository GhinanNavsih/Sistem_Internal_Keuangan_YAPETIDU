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
  const { createReservation, listReservations, performReservationAction, readBookingSurat } = await import(
    '../src/lib/server/venueReservations'
  );
  const { listReturnInspections } = await import('../src/lib/server/venueInspections');
  const { parseManagementRequest } = await import('../src/lib/venueManagement');
  const { addDays, parseReservationRequest, requestSlots } = await import('../src/lib/venueReservation');
  const { HttpError } = await import('../src/lib/server/auth');
  type Action = Parameters<typeof performManagementAction>[2];

  const now = new Date('2026-12-24T02:00:00Z');
  // Every write gets a moment of its own, as in real use: notices are numbered by the millisecond.
  let writes = 0;
  const moment = () => new Date(now.getTime() + 10 * (writes += 1));
  const head = { uid: 'head-1', name: 'Kepala Pekarya', role: 'satker_head', email: 'kepala@example.test' };
  const act = (action: Action, body: Record<string, unknown>, actor = head) =>
    performManagementAction(db, actor, action, parseManagementRequest(body), moment());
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
  const owner = { uid: 'head-1', role: 'satker_head' as const, email: null, displayName: 'Kepala Pekarya' };
  const bookSameSlot = () =>
    createReservation(
      db,
      owner,
      // The shape a form opened before requests had several slots still sends.
      parseReservationRequest({
        gedungId: 'GDG-03', ruangan: 'Theater Room', waktu: '2026-12-29', jamMulai: '09:00', jamSelesai: '11:00',
        kegiatan: 'Rapat Pekarya', pemohon: 'SatKer Pekarya', kontak: '081234567890', equipment: [],
      }),
      moment(),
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
  const cancelled = await act('cancel', { bookingId: 'S-1', note: 'Gedung direnovasi', wholeRequest: true });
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
    performManagementAction(db, head, action, parseManagementRequest({ bookingId: 'PJM-5', ...body }), moment(), loader);
  const book = (waktu: string, loader: typeof withClass | typeof siakadDown) =>
    createReservation(
      db,
      owner,
      parseReservationRequest({
        slots: [{ gedungId: 'GDG-03', ruangan: 'Theater Room', waktu, jamMulai: '10:00', jamSelesai: '11:00' }],
        kegiatan: 'Rapat', pemohon: 'SatKer Pekarya', kontak: '081234567890', equipment: [],
      }),
      moment(),
      loader,
    );
  await assert.rejects(decide('approve', {}, withClass), refused(409, /jadwal SIAKAD: Kuliah Statistika/));
  await assert.rejects(
    decide('reject', { note: 'Ada kuliah.', alternatives: [{ waktu: '2027-01-13', jam: '08:00 - 10:00' }] }, withClass),
    refused(409, /baru saja terisi/),
  );
  assert.equal((await read('PJM-5')).status, 'menunggu_biro_umum');
  await assert.rejects(book('2027-01-13', withClass), refused(409, /13 Januari 2027: Dipakai kuliah jam 09:00 - 10:30/));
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

  // 11. One request for several places and dates: a booking per slot, one notice per inbox, the letter stored once.
  await db.doc('simpel_gedung/GDG-04').set({
    nama: 'Auditorium', singkatan: 'AUD', lokasi: 'Sektor Selatan', inventarisList: [],
    ruanganList: [{ nama: 'Ruang Utama', status: 'Tersedia', fasilitasBawaan: [] }],
  });
  const theater = (waktu: string, jamMulai = '08:00', jamSelesai = '10:00') => ({
    gedungId: 'GDG-03', ruangan: 'Theater Room', waktu, jamMulai, jamSelesai,
  });
  const small = (waktu: string) => ({ ...theater(waktu), ruangan: 'Aula Kecil' });
  const hall = (waktu: string) => ({ ...theater(waktu), gedungId: 'GDG-04', ruangan: 'Ruang Utama' });
  const letter = `data:application/pdf;base64,${'B'.repeat(600_000)}`;
  const reserve = (slots: ReturnType<typeof theater>[], extra: Record<string, unknown> = {}) =>
    createReservation(
      db,
      owner,
      parseReservationRequest({
        slots, kegiatan: 'Dies Natalis', pemohon: 'SatKer Pekarya', kontak: '081234567890', equipment: [], ...extra,
      }),
      moment(),
      siakadDown,
    );
  const count = async (collection = 'simpel_bookings') => (await db.collection(collection).count().get()).data().count;

  const dies = await reserve([hall('2027-02-03'), theater('2027-02-01'), small('2027-02-01')], {
    equipment: [{ name: 'Mic Wireless', qty: 2 }], suratName: 'SK.pdf', suratBase64: letter,
  });
  const storedDies = await Promise.all(dies.map((booking) => read(booking.id)));
  assert.deepEqual(
    storedDies.map((booking) => [booking.gedung, booking.ruangan, booking.waktu, booking.sakuGroupIndex, booking.sakuGroupTotal]),
    [
      ['Gedung Kuliah Kampus Utama', 'Theater Room', '2027-02-01', 1, 3],
      ['Gedung Kuliah Kampus Utama', 'Aula Kecil', '2027-02-01', 2, 3],
      ['Auditorium', 'Ruang Utama', '2027-02-03', 3, 3],
    ],
  );
  assert.deepEqual(storedDies.map((booking) => booking.suratBase64?.length ?? 0), [letter.length, 0, 0]);
  for (const booking of dies) {
    assert.equal((await readBookingSurat(db, booking.id)).surat.files[0]?.base64, letter, `letter of ${booking.id}`);
  }
  assert.deepEqual(await mailTo(dies[0].id), ['biroumum@unipdu.ac.id', 'maintenance@unipdu.ac.id']);
  const mine = await listReservations(db, owner);
  const listedDies = requestSlots(mine, mine.find((entry) => entry.id === dies[2].id)!);
  assert.deepEqual(listedDies.map((entry) => [entry.slotCaption, entry.lokasi]), [
    ['jadwal 1/3', ''], ['jadwal 2/3', ''], ['jadwal 3/3', 'Sektor Selatan'],
  ]);

  // 12. All or nothing: a taken slot, a slot twice, or microphones that run out between the slots stores none of them.
  const before12 = [await count(), await count('simpel_emails')];
  await assert.rejects(
    reserve([small('2027-02-05'), theater('2027-02-01', '09:00', '11:00'), small('2027-02-06')]),
    refused(409, /^1 dari 3 jadwal belum bisa dipesan\. Jadwal 2 \(Theater Room, Senin, 1 Februari 2027\): Sudah terpakai jam 08:00 - 10:00 \(Dies Natalis\)\.$/),
  );
  await assert.rejects(
    reserve([small('2027-02-05'), theater('2027-02-05'), small('2027-02-05')]),
    refused(409, /^2 dari 3 .*Jadwal 1 .*Bertumpuk dengan jadwal 3\..*Jadwal 3 .*Bertumpuk dengan jadwal 1\./),
  );
  const mics = (qty: number) => ({ equipment: [{ name: 'Mic Wireless', qty }] });
  await assert.rejects(reserve([small('2027-02-05'), theater('2027-02-05')], mics(3)), refused(409, /tidak mencukupi: Mic Wireless/));
  await assert.rejects(reserve([small('2027-02-05'), hall('2027-02-05')], { equipment: [{ name: 'Kursi Lipat', qty: 1 }] }), refused(400, /tidak ada di Auditorium/));
  await assert.rejects(
    reserve(Array.from({ length: 31 }, (_, index) => theater(addDays('2027-03-01', index)))), refused(400, /Maksimal 30 jadwal/),
  );
  assert.deepEqual([await count(), await count('simpel_emails')], before12, 'nothing half stored, nobody notified');
  assert.equal((await reserve([small('2027-02-05'), theater('2027-02-05')], mics(2))).length, 2);
  assert.equal((await reserve(Array.from({ length: 30 }, (_, index) => theater(addDays('2027-03-01', index))))).length, 30, 'the largest request');

  // Several letter files up to the limit fit in one booking and open from every slot; anything more is refused.
  const pdf = (name: string, bytes: number) => ({ name, base64: `data:application/pdf;base64,${'C'.repeat((bytes / 3) * 4)}` });
  const files = [pdf('SK.pdf', 409_500), pdf('Rundown.pdf', 307_200)];
  const filesOf = async (id: string) => (await readBookingSurat(db, id)).surat.files;
  const attached = await reserve([theater('2027-04-01'), small('2027-04-02')], { suratFiles: files });
  for (const booking of attached) assert.deepEqual(await filesOf(booking.id), files, `files of ${booking.id}`);
  await assert.rejects(reserve([theater('2027-04-03')], { suratFiles: [...files, pdf('Lampiran.pdf', 300)] }), refused(400, /maksimal 700 KB/));
  // Older bookings hold the first file's content in the list as well.
  const older = [pdf('SK.pdf', 300), pdf('Rundown.pdf', 600)];
  await db.doc(`simpel_bookings/${attached[0].id}`).update({ suratBase64: older[0].base64, suratFiles: older });
  assert.deepEqual(await filesOf(attached[1].id), older);

  // 13. Requests sent at the same moment that share one slot, in opposite order: exactly one is stored, whole.
  const beforeRace = await count();
  const rush = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => {
    const own = addDays('2027-04-10', index);
    return reserve(index % 2 ? [theater(own), theater('2027-04-05')] : [theater('2027-04-05'), theater(own)], { kegiatan: `Rebutan ${index}` });
  }));
  assert.equal(rush.filter((entry) => entry.status === 'fulfilled').length, 1, 'requests that got the shared slot');
  for (const entry of rush) if (entry.status === 'rejected') assert.ok(refused(409, /Sudah terpakai/)(entry.reason), String(entry.reason));
  assert.equal(await count(), beforeRace + 2, 'only the slots of the request that got through');

  // 14. Whole requests of a student. Two of them share an hour: approving both at once lets one through, all of it.
  const student = (id: string, group: string, index: number, total: number, extra: Record<string, unknown>) =>
    seed(id, {
      source: 'siakad', siakadOwner: `mahasiswa:${group}`, sakuGroupId: `GRP-${group}`, sakuGroupIndex: index, sakuGroupTotal: total,
      fasilitasTambahan: [], suratBase64: null, ...extra,
    });
  await student('A-1', 'A', 1, 2, { waktu: '2027-05-03' });
  await student('A-2', 'A', 2, 2, { waktu: '2027-05-04' });
  await student('B-1', 'B', 1, 2, { waktu: '2027-05-04', jam: '09:00 - 11:00' });
  await student('B-2', 'B', 2, 2, { waktu: '2027-05-05' });
  const whole = (action: Action, bookingId: string, body: Record<string, unknown> = {}, actor = head) =>
    act(action, { bookingId, wholeRequest: true, ...body }, actor);
  const statuses = (...ids: string[]) => Promise.all(ids.map(async (id) => (await read(id)).status));
  const both = await Promise.allSettled([whole('approve', 'A-2'), whole('approve', 'B-1')]);
  assert.deepEqual(both.map((entry) => entry.status).sort(), ['fulfilled', 'rejected']);
  const [won, lost] = both[0].status === 'fulfilled' ? ['A', 'B'] : ['B', 'A'];
  assert.deepEqual(await statuses(`${won}-1`, `${won}-2`), ['disetujui', 'disetujui']);
  assert.deepEqual(await statuses(`${lost}-1`, `${lost}-2`), ['menunggu_biro_umum', 'menunggu_biro_umum'], 'no half approval');
  assert.deepEqual(await mailTo(`${won}-1`), ['biroumum@unipdu.ac.id', 'ketua@example.test', 'maintenance@unipdu.ac.id'], 'one notice each');
  assert.deepEqual(await mailTo(`${won}-2`), []);

  // The slot in the way is named; once it is refused, the rest is approved in one go.
  const [taken, free] = lost === 'B' ? ['B-1', 'B-2'] : ['A-2', 'A-1'];
  await assert.rejects(whole('approve', free), refused(409, /^Theater Room · Gedung Kuliah Kampus Utama, 4 Mei 2027: Ruangan sudah dipakai/));
  await act('reject', { bookingId: taken, note: 'Bentrok.' });
  assert.deepEqual((await whole('approve', free)).changedIds, [free]);
  assert.deepEqual(await statuses(taken, free), ['ditolak', 'disetujui']);

  // 15. BAK's step, a refusal and equipment for a whole request; a booking of someone else with the same group stays out of it.
  for (const [index, waktu] of ['2027-05-10', '2027-05-11', '2027-05-12'].entries()) {
    await student(`C-${index + 1}`, 'C', index + 1, 3, { waktu, status: 'menunggu_bak' });
  }
  await student('X-1', 'C', 1, 3, { waktu: '2027-05-13', siakadOwner: 'mahasiswa:lain' });
  await assert.rejects(whole('validate', 'C-1'), refused(409), 'still only Super Admin');
  await whole('validate', 'C-1', {}, { ...head, uid: 'admin', role: 'super_admin' });
  assert.deepEqual(await statuses('C-1', 'C-2', 'C-3'), Array(3).fill('menunggu_biro_umum'));
  await assert.rejects(
    whole('reject', 'C-2', { note: 'x', alternatives: [{ waktu: '2027-05-14', jam: '08:00 - 10:00' }] }),
    refused(400, /hanya dapat ditawarkan untuk satu jadwal/),
  );
  assert.deepEqual([...(await whole('reject', 'C-2', { note: 'Panitia belum siap.' })).changedIds].sort(), ['C-1', 'C-2', 'C-3']);
  assert.deepEqual(await statuses('C-1', 'C-2', 'C-3', 'X-1'), ['ditolak', 'ditolak', 'ditolak', 'menunggu_biro_umum']);

  const threeMics = { waktu: '2027-05-17', fasilitasTambahan: ['3x Mic Wireless'] };
  await student('D-1', 'D', 1, 2, threeMics);
  await student('D-2', 'D', 2, 2, { ...threeMics, ruangan: 'Aula Kecil' });
  await assert.rejects(whole('approve', 'D-1'), refused(409, /Mic Wireless/), '4 microphones, not 6');
  await act('request-revision', { bookingId: 'D-2', note: 'Mic tersisa satu.', revision: [{ name: 'Mic Wireless', qty: 1 }], wholeRequest: true });
  assert.deepEqual(await statuses('D-1', 'D-2'), ['menunggu_biro_umum', 'menunggu_konfirmasi_mhs'], 'a revision is about one slot');

  // 16. The applicant cancels one slot, then everything that is left; a slot already handed over stays.
  const cancel = (bookingId: string, wholeRequest: boolean, caller: { uid: string; role: string } = owner) =>
    performReservationAction(db, caller, bookingId, 'cancel', { wholeRequest }, moment());
  await assert.rejects(cancel(dies[0].id, true, { uid: 'someone', role: 'satker_head_loyalis' }), refused(403));
  assert.deepEqual((await cancel(dies[1].id, false)).map(({ id }) => id), [dies[1].id]);
  await db.doc(`simpel_bookings/${dies[0].id}`).update({ serahTerimaSelesai: true });
  assert.deepEqual((await cancel(dies[2].id, true)).map(({ id }) => id), [dies[2].id]);
  assert.deepEqual(await statuses(...dies.map(({ id }) => id)), ['disetujui', 'ditolak', 'ditolak']);
  assert.equal((await reserve([small('2027-02-01'), hall('2027-02-03')])).length, 2, 'the freed slots can be booked again');

  console.log('Venue management emulator test passed.');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
