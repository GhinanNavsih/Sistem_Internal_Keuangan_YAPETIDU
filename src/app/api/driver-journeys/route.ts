import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import admin from '@/lib/firebase-admin';
import { adminDb } from '@/lib/firebase-admin';
import { assertDateOnly, assertPekaryaActivityProofUrl } from '@/lib/payroll/domain';
import {
  calculateDriverJourneyLoopOperationalCosts,
  calculatePlannedDriverJourney,
  CURRENT_MEAL_ACCOUNTING_MODE,
  DEFAULT_DRIVER_JOURNEY_POINT,
  DEFAULT_DRIVER_VEHICLE_NAME,
  DEFAULT_FUEL_PROCUREMENT_MODE,
  getDriverVehicleRate,
  isFuelProcurementMode,
  isDriverVehicleName,
  MAX_MAIN_DESTINATIONS,
  MEASURED_LOOP_AUTHORIZATION,
  normalizeDriverJourneyDestinations,
  normalizeDriverJourneyLocation,
  type DriverJourneyLocation,
  type DriverVehicleName,
} from '@/lib/payroll/driverJourney';
import {
  CURRENT_FUEL_RESERVATION_VERSION,
  createFuelLedgerContext,
  flushFuelLedger,
  getBalanceFromContext,
  getVehicleFuelBalance,
  getVehicleFuelBalances,
  releaseFuelReservation,
  reservationFields,
  reservationFromJourney,
  reserveFuel,
  type FuelReservationRecord,
  VehicleFuelConflictError,
} from '@/lib/payroll/vehicleFuel';
import {
  driverVehicleChangesFrom,
  hasClaimedDriverJourney,
  isSelfCreatedDriverJourney,
  planDriverVehicleChange,
  type DriverVehicleChange,
} from '@/lib/payroll/driverPiket';
import {
  buildPekaryaActivityIdentity,
  pekaryaPayrollPeriodForDate,
} from '@/lib/payroll/pekaryaSpj';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import {
  errorResponse,
  HttpError,
  requireAuthenticatedProfile,
  requireRole,
  requireSatkerHeadPage,
} from '@/lib/server/auth';
import { parseProofPhoto } from '@/lib/server/photoEvidence';

export const dynamic = 'force-dynamic';

const SAFE_JOURNEY_ID = /^JRN-[A-Za-z0-9_-]{6,180}$/;
const MAX_MONEY = 100_000_000;

function requireSopirProfile(actor: Awaited<ReturnType<typeof requireAuthenticatedProfile>>) {
  requireRole(actor, ['honorer']);
  if (!actor.linkedEmployeeId || !actor.permittedCategories.includes('SOPIR')) {
    throw new HttpError(403, 'Akun ini tidak terdaftar sebagai Sopir.');
  }
}

function requireJourneyManager(actor: Awaited<ReturnType<typeof requireAuthenticatedProfile>>) {
  requireRole(actor, ['super_admin', 'satker_head']);
  if (actor.role !== 'super_admin' && !actor.permittedCategories.includes('SOPIR')) {
    throw new HttpError(403, 'Anda tidak memiliki kewenangan untuk perjalanan Sopir.');
  }
}

function stringField(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new HttpError(400, `${field} tidak valid.`);
  }
  return value.trim();
}

function numberField(
  value: unknown,
  field: string,
  options: { min?: number; max?: number; integer?: boolean } = {},
): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    (options.min !== undefined && value < options.min) ||
    (options.max !== undefined && value > options.max) ||
    (options.integer && !Number.isSafeInteger(value))
  ) {
    throw new HttpError(400, `${field} tidak valid.`);
  }
  return value;
}

function timeField(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(value)) {
    throw new HttpError(400, `${field} wajib diisi (JJ:MM).`);
  }
  return value;
}

function dateField(value: unknown, field: string): string {
  const date = stringField(value, field, 10);
  try {
    assertDateOnly(date);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : `${field} tidak valid.`);
  }
  return date;
}

function mainDestinationsField(value: unknown, legacyEndPoint?: unknown): string[] {
  const rawValues = value === undefined
    ? [legacyEndPoint]
    : value;
  if (!Array.isArray(rawValues) || rawValues.length < 1 || rawValues.length > MAX_MAIN_DESTINATIONS) {
    throw new HttpError(
      400,
      `Tujuan utama harus berisi 1 sampai ${MAX_MAIN_DESTINATIONS} lokasi.`,
    );
  }
  return rawValues.map((item, index) => {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > 300) {
      throw new HttpError(400, `Tujuan utama ke-${index + 1} tidak valid.`);
    }
    return item.trim();
  });
}

function journeyLocationField(
  value: unknown,
  address: string,
  field: string,
): DriverJourneyLocation | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const location = normalizeDriverJourneyLocation(value, address);
  if (!location) throw new HttpError(400, `${field} tidak valid.`);
  return location;
}

function journeyLocationsField(
  value: unknown,
  addresses: string[],
  field: string,
): Array<DriverJourneyLocation | null> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length !== addresses.length) {
    throw new HttpError(400, `${field} tidak valid.`);
  }
  return value.map((item, index) => {
    const location = journeyLocationField(item, addresses[index], `${field} ke-${index + 1}`);
    return location ?? null;
  });
}

function jakartaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function canDriverAccessJourney(
  data: FirebaseFirestore.DocumentData,
  actor: Awaited<ReturnType<typeof requireAuthenticatedProfile>>,
): boolean {
  return Boolean(
    actor.linkedEmployeeId &&
    (
      data.employeeId === actor.linkedEmployeeId ||
      data.assignedTo === actor.linkedEmployeeId
    )
  );
}

function payrollPeriodFromJourney(data: FirebaseFirestore.DocumentData): string {
  const storedPeriod = [data.payrollPeriod, data.period].find(
    (value) => typeof value === 'string' && /^\d{4}-\d{2}$/.test(value),
  );
  if (typeof storedPeriod === 'string') return storedPeriod;
  const activityDate = String(data.activityDate || data.journeyDate || '');
  try {
    assertDateOnly(activityDate);
    return pekaryaPayrollPeriodForDate(activityDate);
  } catch {
    throw new HttpError(409, 'Periode payroll perjalanan tidak dapat ditentukan.');
  }
}

function journeyFuelMode(data: FirebaseFirestore.DocumentData): 'hold_accumulate' | 'procure_release' | 'standard_direct' {
  return isFuelProcurementMode(data.fuelProcurementMode)
    ? data.fuelProcurementMode
    : DEFAULT_FUEL_PROCUREMENT_MODE;
}

async function attachVehicleFuelBalance(
  journey: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const vehicleName = typeof journey.vehicleName === 'string' ? journey.vehicleName : '';
  if (!isDriverVehicleName(vehicleName) || vehicleName === DEFAULT_DRIVER_VEHICLE_NAME) {
    return {
      ...journey,
      fuelProcurementMode: journeyFuelMode(journey),
      fuelBalance: null,
    };
  }
  return {
    ...journey,
    fuelProcurementMode: journeyFuelMode(journey),
    fuelBalance: await getVehicleFuelBalance(vehicleName),
  };
}

async function assertJourneyPeriodOpen(
  transaction: FirebaseFirestore.Transaction,
  period: string,
): Promise<void> {
  const snapshot = await transaction.get(
    adminDb.collection('PayrollPeriods').doc(period),
  );
  if (snapshot.data()?.attendanceStatus === 'closed') {
    throw new HttpError(
      409,
      `Periode payroll ${period} sudah ditutup; perjalanan dan bukti historisnya tidak dapat diubah.`,
    );
  }
}

/**
 * Returns the authenticated driver's journeys. The client used to call this
 * endpoint while it did not exist, then fall back to a direct Firestore read.
 * Keeping this read behind the Admin SDK gives the report page a reliable,
 * authenticated path without widening browser rules for arbitrary employee
 * IDs.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'pre_otorisasi');
    const searchParams = new URL(request.url).searchParams;
    const requestedDriverId = searchParams.get('driverId');
    const requestedPeriod = searchParams.get('period');

    const isManager = actor.role === 'super_admin' || actor.role === 'satker_head';
    if (!isManager) {
      if (actor.role !== 'honorer' || !actor.linkedEmployeeId) {
        throw new HttpError(403, 'Hanya akun Sopir yang dapat memuat perjalanan dinas.');
      }
      if (!actor.permittedCategories.includes('SOPIR')) {
        throw new HttpError(403, 'Akun ini tidak terdaftar sebagai Sopir.');
      }
      if (requestedDriverId && requestedDriverId !== actor.linkedEmployeeId) {
        throw new HttpError(403, 'Anda hanya dapat memuat perjalanan milik sendiri.');
      }
    } else if (actor.role === 'satker_head' && !actor.permittedCategories.includes('SOPIR')) {
      throw new HttpError(403, 'Anda tidak memiliki kewenangan untuk perjalanan Sopir.');
    }

    const requestedJourneyId = searchParams.get('journeyId');
    if (requestedJourneyId) {
      if (!SAFE_JOURNEY_ID.test(requestedJourneyId)) {
        throw new HttpError(400, 'ID perjalanan tidak valid.');
      }
      const journeySnapshot = await adminDb.collection('DriverJourneys').doc(requestedJourneyId).get();
      if (!journeySnapshot.exists) {
        throw new HttpError(404, 'Perjalanan dinas tidak ditemukan.');
      }
      const journey = journeySnapshot.data()!;
      if (!isManager && !canDriverAccessJourney(journey, actor)) {
        throw new HttpError(403, 'Perjalanan dinas ini bukan milik Anda.');
      }
      return NextResponse.json({
        journey: await attachVehicleFuelBalance({ id: journeySnapshot.id, ...journey }),
      });
    }

    let query: FirebaseFirestore.Query = adminDb.collection('DriverJourneys');
    if (requestedPeriod) {
      query = query.where('period', '==', requestedPeriod);
    }
    if (!isManager) {
      query = query.where('employeeId', '==', actor.linkedEmployeeId!);
    }
    const snapshot = await query.get();

    const balances = new Map(
      (await getVehicleFuelBalances()).map((balance) => [balance.vehicleName, balance]),
    );
    const journeys = snapshot.docs.map((document) => {
      const data = document.data();
      const vehicleName = isDriverVehicleName(data.vehicleName) ? data.vehicleName : null;
      return {
        id: document.id,
        ...data,
        fuelProcurementMode: journeyFuelMode(data),
        fuelBalance: vehicleName ? balances.get(vehicleName) || null : null,
      };
    });

    return NextResponse.json({ journeys });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'pre_otorisasi');
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    const action = typeof body?.action === 'string' ? body.action : '';

    if (action === 'authorize') {
      requireJourneyManager(actor);

      const activityName = stringField(body?.activityName, 'Nama kegiatan', 180);
      const activityDate = dateField(body?.activityDate, 'Tanggal perjalanan');
      const period = stringField(body?.period, 'Periode', 7);
      const expectedPeriod = pekaryaPayrollPeriodForDate(activityDate);
      if (period !== expectedPeriod) {
        throw new HttpError(409, `Tanggal perjalanan berada pada periode payroll ${expectedPeriod}.`);
      }
      const startPoint = body?.startPoint === undefined
        ? DEFAULT_DRIVER_JOURNEY_POINT
        : stringField(body.startPoint, 'Titik awal', 300);
      const mainDestinations = mainDestinationsField(body?.mainDestinations, body?.endPoint);
      const endPoint = mainDestinations[0];
      const startPointLocation = journeyLocationField(
        body?.startPointLocation,
        startPoint,
        'Koordinat titik awal',
      );
      const mainDestinationLocations = journeyLocationsField(
        body?.mainDestinationLocations,
        mainDestinations,
        'Koordinat tujuan utama',
      );
      const requestedVehicleName = stringField(body?.vehicleName, 'Jenis kendaraan', 80);
      if (!isDriverVehicleName(requestedVehicleName)) {
        throw new HttpError(400, 'Jenis kendaraan tidak dikenal.');
      }
      const vehicleName = requestedVehicleName;
      const requestedFuelMode = body?.fuelProcurementMode === undefined
        ? DEFAULT_FUEL_PROCUREMENT_MODE
        : body.fuelProcurementMode;
      if (!isFuelProcurementMode(requestedFuelMode)) {
        throw new HttpError(400, 'Mode pengadaan BBM tidak valid.');
      }
      if (vehicleName === DEFAULT_DRIVER_VEHICLE_NAME && requestedFuelMode !== DEFAULT_FUEL_PROCUREMENT_MODE) {
        throw new HttpError(400, 'Kendaraan Ndalem hanya menggunakan Pengisian Standard.');
      }
      // docs/adr/0001: authorization measures the whole loop and plans the
      // departure and return, the inputs the sopir's report is paid on. A page
      // still sending the old one-way figures has to be reloaded first.
      if (body?.authorizationRule !== MEASURED_LOOP_AUTHORIZATION) {
        throw new HttpError(
          409,
          'Halaman otorisasi sudah diperbarui. Muat ulang halaman, lalu isi jam berangkat dan kembali.',
        );
      }
      const loopDistanceKm = numberField(body?.loopDistanceKm, 'Jarak pulang-pergi', { min: 0.001, max: 20_000 });
      const loopDurationHours = numberField(body?.loopDurationHours, 'Durasi tempuh', { min: 0.001, max: 20_000 });
      const departureTime = timeField(body?.departureTime, 'Jam berangkat');
      const returnDate = dateField(body?.returnDate, 'Tanggal kembali');
      const returnTime = timeField(body?.returnTime, 'Jam kembali');
      let plan: ReturnType<typeof calculatePlannedDriverJourney>;
      try {
        plan = calculatePlannedDriverJourney({
          loopDistanceKm,
          loopDurationHours,
          departureDate: activityDate,
          departureTime,
          returnDate,
          returnTime,
        });
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : 'Jadwal perjalanan tidak valid.');
      }
      // Older readers double `distanceKm` and `durationHours` to get the round
      // trip, so a measured-loop journey stores half the loop there. The loop
      // itself is `totalDistanceKm` and `plannedRouteDurationHours`.
      const distanceKm = loopDistanceKm / 2;
      const durationHours = loopDurationHours / 2;
      // The authorized duration the audit compares meals against: the planned
      // Durasi perjalanan. The sopir's report takes its Komponen Waktu seed
      // from `plannedRouteDurationHours` instead.
      const customDurationPP = plan.journeyDurationHours;
      const tollParkingFee = numberField(body?.tollParkingFee ?? 0, 'Tol & parkir', { min: 0, max: MAX_MONEY });
      const requestedJourneyId = body?.journeyId;
      const journeyId = requestedJourneyId
        ? stringField(requestedJourneyId, 'ID perjalanan', 180)
        : `JRN-${activityDate.replaceAll('-', '')}-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
      if (!SAFE_JOURNEY_ID.test(journeyId)) {
        throw new HttpError(400, 'ID perjalanan tidak valid.');
      }
      const reservationId = `FUEL-${journeyId}-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`;

      const assignedTo = typeof body?.assignedTo === 'string' && body.assignedTo.trim()
        ? body.assignedTo.trim()
        : null;
      if (assignedTo && !/^[A-Za-z0-9_-]{1,180}$/.test(assignedTo)) {
        throw new HttpError(400, 'ID Sopir tidak valid.');
      }
      const journeyRef = adminDb.collection('DriverJourneys').doc(journeyId);
      const result = await adminDb.runTransaction(async (transaction) => {
        const existingSnapshot = await transaction.get(journeyRef);
        const existing = existingSnapshot.exists ? existingSnapshot.data()! : null;
        await assertJourneyPeriodOpen(transaction, period);
        if (existing) {
          const existingPeriod = payrollPeriodFromJourney(existing);
          if (existingPeriod !== period) {
            await assertJourneyPeriodOpen(transaction, existingPeriod);
          }
        }
        if (existing && !['unassigned', 'open', 'assigned'].includes(String(existing.status || ''))) {
          throw new HttpError(409, 'Perjalanan yang sudah dimulai atau diproses tidak dapat diubah.');
        }

        const assignedTo = typeof body?.assignedTo === 'string' && body.assignedTo.trim().length > 0 ? body.assignedTo.trim() : null;
        let assignedToName: string | null = null;
        if (assignedTo) {
          const driverSnapshot = await transaction.get(
            adminDb.collection('Employees_BlueCollar').doc(assignedTo),
          );
          if (
            !driverSnapshot.exists ||
            driverSnapshot.data()?.employment?.status !== 'active' ||
            driverSnapshot.data()?.employment?.jobCategory !== 'SOPIR'
          ) {
            throw new HttpError(400, 'Sopir yang dipilih tidak aktif atau bukan kategori SOPIR.');
          }
          assignedToName = String(driverSnapshot.data()?.name || 'Sopir');
        }

        const baseOperationalCosts = calculateDriverJourneyLoopOperationalCosts(
          loopDistanceKm,
          plan.journeyDurationHours,
          vehicleName,
          tollParkingFee,
          { mealAccountingMode: CURRENT_MEAL_ACCOUNTING_MODE },
        );
        const previousReservation = existing ? reservationFromJourney(existing) : null;
        if (previousReservation?.fuelReservationState === 'committed') {
          throw new HttpError(409, 'Reservasi BBM yang sudah diselesaikan tidak dapat diedit.');
        }
        const balanceVehicles = [
          vehicleName,
          previousReservation?.fuelReservationVehicleName,
        ].filter(
          (value): value is DriverVehicleName =>
            typeof value === 'string' &&
            isDriverVehicleName(value) &&
            value !== DEFAULT_DRIVER_VEHICLE_NAME,
        );
        const fuelContext = balanceVehicles.length > 0
          ? await createFuelLedgerContext(transaction, balanceVehicles, {
              uid: actor.uid,
              displayName: actor.displayName,
              role: actor.role,
            })
          : null;
        if (fuelContext && previousReservation?.fuelReservationState === 'reserved') {
          releaseFuelReservation(
            fuelContext,
            previousReservation,
            'Revisi otorisasi perjalanan sebelum klaim',
            journeyId,
          );
        }
        let reservation: FuelReservationRecord;
        if (requestedFuelMode === DEFAULT_FUEL_PROCUREMENT_MODE) {
          reservation = {
            fuelReservationVersion: CURRENT_FUEL_RESERVATION_VERSION,
            fuelReservationId: reservationId,
            fuelReservationState: 'none',
            fuelReservationVehicleName: vehicleName,
            fuelProcurementMode: requestedFuelMode,
            baseFuelAllowance: Math.ceil(baseOperationalCosts.baseOperationalCost),
            heldFuelAmount: 0,
            procuredAccumulatedAmount: 0,
            fuelReservationBalanceFlagged: false,
            fuelReservationBalanceShortfall: 0,
          };
        } else if (fuelContext) {
          reservation = reserveFuel(fuelContext, {
            journeyId,
            reservationId,
            vehicleName,
            mode: requestedFuelMode,
            baseFuelAllowance: baseOperationalCosts.baseOperationalCost,
            reason: 'Reservasi BBM saat otorisasi perjalanan',
          });
        } else {
          throw new HttpError(409, 'Saldo BBM kendaraan tidak dapat diproses.');
        }
        const operationalCosts = calculateDriverJourneyLoopOperationalCosts(
          loopDistanceKm,
          plan.journeyDurationHours,
          vehicleName,
          tollParkingFee,
          {
            fuelProcurementMode: requestedFuelMode,
            procuredAccumulatedAmount: reservation.procuredAccumulatedAmount,
            mealAccountingMode: CURRENT_MEAL_ACCOUNTING_MODE,
          },
        );
        const status = assignedTo ? 'assigned' : 'unassigned';
        const now = admin.firestore.FieldValue.serverTimestamp();
        const journeyData: Record<string, unknown> = {
          activityName,
          activityDate,
          journeyDate: activityDate,
          startPoint,
          endPoint,
          mainDestinations,
          ...(startPointLocation !== undefined ? { startPointLocation } : {}),
          ...(mainDestinationLocations !== undefined ? { mainDestinationLocations } : {}),
          vehicleName,
          vehicleRate: operationalCosts.vehicleRate,
          distanceKm,
          totalDistanceKm: loopDistanceKm,
          durationHours,
          customDurationPP,
          authorizationRule: MEASURED_LOOP_AUTHORIZATION,
          plannedRouteDurationHours: loopDurationHours,
          plannedDepartureTime: departureTime,
          plannedReturnDate: returnDate,
          plannedReturnTime: returnTime,
          plannedJourneyDurationHours: plan.journeyDurationHours,
          plannedNightCount: plan.nightCount,
          baseOperationalCost: operationalCosts.baseOperationalCost,
          mealAllowance: operationalCosts.mealAllowance,
          // Stamped so a journey keeps the treatment it was authorized under
          // even if policy changes before it is reported and audited.
          mealAccountingMode: operationalCosts.mealAccountingMode,
          grossMealAllowance: operationalCosts.grossMealAllowance,
          tollParkingFee,
          preAuthorizedToll: tollParkingFee,
          totalOperationalCost: operationalCosts.totalOperationalCost,
          ...reservationFields(reservation),
          fuelModeSelectionRequired: false,
          // The exact Upah Bersih if the journey runs as planned, by the rules
          // the sopir's report is paid under. No range any more.
          estimatedComponentJarak: plan.componentJarak,
          estimatedComponentWaktu: plan.componentWaktu,
          estimatedMealWage: plan.mealWage,
          estimatedShortTripMeal: plan.shortTripMeal,
          estimatedNightPremium: plan.nightPremium,
          estimatedBaseDriverWage: plan.upahBersih,
          estimatedMaxDriverWage: admin.firestore.FieldValue.delete(),
          // Location-only flow: clear historical Google Places photo URLs so
          // rendering a journey cannot trigger the Places Photo SKU.
          destinationImageUrl: null,
          assignedTo,
          assignedToName,
          status,
          period,
          payrollPeriod: period,
          updatedAt: now,
          authorizedBy: actor.uid,
          authorizedByName: actor.displayName,
        };

        if (existing && startPointLocation === undefined && existing.startPoint !== startPoint) {
          journeyData.startPointLocation = null;
        }
        if (
          existing &&
          mainDestinationLocations === undefined &&
          JSON.stringify(normalizeDriverJourneyDestinations(existing.mainDestinations, existing.endPoint)) !==
            JSON.stringify(mainDestinations)
        ) {
          journeyData.mainDestinationLocations = mainDestinations.map(() => null);
        }

        if (!existing) {
          journeyData.id = journeyId;
          journeyData.createdAt = now;
          journeyData.authorizedAt = now;
          journeyData.createdBy = actor.uid;
        }
        if (fuelContext) flushFuelLedger(fuelContext);
        transaction.set(journeyRef, journeyData, { merge: true });
        return { journeyId, status };
      });

      return NextResponse.json(result, { status: 201 });
    }

    if (action === 'create_self') {
      requireSopirProfile(actor);
      const rawActivityName = typeof body?.activityName === 'string' ? body.activityName.trim() : '';
      const activityName = rawActivityName
        ? stringField(rawActivityName, 'Nama kegiatan', 180)
        : 'Perjalanan Dinas';
      const authorizationProofPhoto = parseProofPhoto(body?.authorizationProofPhoto);
      try {
        assertPekaryaActivityProofUrl(authorizationProofPhoto.url, actor.linkedEmployeeId!);
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
      if (
        body?.vehicleName !== undefined &&
        body?.vehicleName !== null &&
        typeof body.vehicleName !== 'string'
      ) {
        throw new HttpError(400, 'Jenis kendaraan tidak valid.');
      }
      const requestedVehicleName =
        typeof body?.vehicleName === 'string' && body.vehicleName.trim()
          ? body.vehicleName.trim()
          : DEFAULT_DRIVER_VEHICLE_NAME;
      if (!isDriverVehicleName(requestedVehicleName)) {
        throw new HttpError(400, 'Jenis kendaraan tidak dikenal.');
      }
      const vehicleName = requestedVehicleName;
      const requestedFuelMode = vehicleName === DEFAULT_DRIVER_VEHICLE_NAME
        ? DEFAULT_FUEL_PROCUREMENT_MODE
        : (body?.fuelProcurementMode === undefined ? 'hold_accumulate' : body.fuelProcurementMode);
      if (!isFuelProcurementMode(requestedFuelMode)) {
        throw new HttpError(400, 'Mode pengadaan BBM tidak valid.');
      }
      if (vehicleName === DEFAULT_DRIVER_VEHICLE_NAME && requestedFuelMode !== DEFAULT_FUEL_PROCUREMENT_MODE) {
        throw new HttpError(400, 'Kendaraan Ndalem hanya menggunakan Pengisian Standard.');
      }
      const activityDate = jakartaToday();
      const period = pekaryaPayrollPeriodForDate(activityDate);

      const result = await adminDb.runTransaction(async (transaction) => {
        const scheduleQuery = adminDb.collection('DriverPiketSchedules').where('date', '==', activityDate);
        const activeJourneyQuery = adminDb
          .collection('DriverJourneys')
          .where('employeeId', '==', actor.linkedEmployeeId);
        const periodRef = adminDb.collection('PayrollPeriods').doc(period);
        const [scheduleSnapshot, activeJourneySnapshot, periodSnapshot] = await Promise.all([
          transaction.get(scheduleQuery),
          transaction.get(activeJourneyQuery),
          transaction.get(periodRef),
        ]);
        if (periodSnapshot.data()?.attendanceStatus === 'closed') {
          throw new HttpError(
            409,
            `Periode payroll ${period} sudah ditutup; perjalanan baru tidak dapat dibuat.`,
          );
        }
        // A driver may self-authorize whether or not they're on today's Piket
        // roster; `hasSchedule` only decides which of the two self-authorized
        // kinds this journey is, for reporting purposes — it is not a gate.
        const hasSchedule = scheduleSnapshot.docs.some(
          (schedule) => schedule.data().driverId === actor.linkedEmployeeId,
        );
        // Read the driver's complete journey set in this transaction. A
        // submitted journey is deliberately not a blocker; only an unresolved
        // claimed journey prevents overlapping reports.
        if (hasClaimedDriverJourney(activeJourneySnapshot.docs.map((journey) => journey.data()))) {
          throw new HttpError(409, 'Anda masih memiliki perjalanan aktif yang belum diselesaikan.');
        }

        const journeyId = `${hasSchedule ? 'JRN-PIKET' : 'JRN-MANDIRI'}-${activityDate.replaceAll('-', '')}-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
        const journeyRef = adminDb.collection('DriverJourneys').doc(journeyId);
        const reservationId = `FUEL-${journeyId}-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`;

        // The route is not known at authorization; distance-derived costs and
        // the BBM reservation are both deferred to report submission, where the
        // driver's actual measured route first becomes available.
        const reservation: FuelReservationRecord = {
          fuelReservationVersion: CURRENT_FUEL_RESERVATION_VERSION,
          fuelReservationId: reservationId,
          fuelReservationState: 'none',
          fuelReservationVehicleName: vehicleName,
          fuelProcurementMode: requestedFuelMode,
          baseFuelAllowance: 0,
          heldFuelAmount: 0,
          procuredAccumulatedAmount: 0,
          fuelReservationBalanceFlagged: false,
          fuelReservationBalanceShortfall: 0,
        };

        const now = admin.firestore.FieldValue.serverTimestamp();
        transaction.create(journeyRef, {
          id: journeyId,
          activityName,
          activityDate,
          journeyDate: activityDate,
          vehicleName,
          vehicleRate: getDriverVehicleRate(vehicleName),
          // Stamped so a journey keeps the treatment it was authorized under
          // even if policy changes before it is reported and audited.
          mealAccountingMode: CURRENT_MEAL_ACCOUNTING_MODE,
          ...reservationFields(reservation),
          fuelModeSelectionRequired: false,
          // Marks this journey as born under the rule that authorizing IS
          // departing. Journeys authorized before this existed were not, so the
          // absence of the flag keeps their sopir-entered departure untouched.
          departureLockedToAuthorization: true,
          authorizationProofPhotoUrl: authorizationProofPhoto.url,
          authorizationProofPhotoAuditMetadata: authorizationProofPhoto.auditMetadata,
          employeeId: actor.linkedEmployeeId,
          employeeName: actor.displayName,
          claimedBy: actor.uid,
          claimedByName: actor.displayName,
          claimedAt: now,
          status: 'claimed',
          isSelfCreatedPiketSpj: hasSchedule,
          isSelfAuthorizedWithoutPiket: !hasSchedule,
          createdAt: now,
          authorizedAt: now,
          authorizedBy: actor.uid,
          authorizedByName: actor.displayName,
          authorizationMode: hasSchedule ? 'driver_piket_self' : 'driver_self_unassigned',
          createdBy: actor.uid,
          period,
          payrollPeriod: period,
        });
        return { journeyId, status: 'claimed' };
      });

      return NextResponse.json(result, { status: 201 });
    }

    if (action === 'select_fuel_mode') {
      requireSopirProfile(actor);
      const journeyId = stringField(body?.journeyId, 'ID perjalanan', 180);
      if (!SAFE_JOURNEY_ID.test(journeyId)) throw new HttpError(400, 'ID perjalanan tidak valid.');
      const requestedFuelMode = body?.fuelProcurementMode;
      if (!isFuelProcurementMode(requestedFuelMode)) {
        throw new HttpError(400, 'Mode pengadaan BBM tidak valid.');
      }
      const journeyRef = adminDb.collection('DriverJourneys').doc(journeyId);
      const reservationId = `FUEL-${journeyId}-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`;
      const result = await adminDb.runTransaction(async (transaction) => {
        const journeySnapshot = await transaction.get(journeyRef);
        if (!journeySnapshot.exists) throw new HttpError(404, 'Perjalanan dinas tidak ditemukan.');
        const journey = journeySnapshot.data()!;
        await assertJourneyPeriodOpen(transaction, payrollPeriodFromJourney(journey));
        if (!canDriverAccessJourney(journey, actor)) {
          throw new HttpError(403, 'Perjalanan dinas ini bukan milik Anda.');
        }
        if (!isSelfCreatedDriverJourney({ ...journey, id: journey.id || journeyId })) {
          throw new HttpError(403, 'Mode BBM mandiri hanya berlaku untuk SPJ mandiri.');
        }
        if (String(journey.status || '') !== 'claimed') {
          throw new HttpError(409, 'Mode BBM hanya dapat dipilih saat perjalanan masih aktif.');
        }
        if (journey.fuelModeSelectionRequired !== true) {
          if (journeyFuelMode(journey) === requestedFuelMode) {
            return {
              journeyId,
              fuelProcurementMode: journeyFuelMode(journey),
              heldFuelAmount: Number(journey.heldFuelAmount || 0),
              procuredAccumulatedAmount: Number(journey.procuredAccumulatedAmount || 0),
              fuelAllowanceForSettlement: Number(journey.fuelAllowanceForSettlement || 0),
              fuelTotalAllocation: Number(journey.fuelTotalAllocation || 0),
              fuelBalance: null,
              idempotent: true,
            };
          }
          throw new HttpError(409, 'Mode BBM perjalanan sudah dikunci.');
        }
        if (journey.vehicleName === DEFAULT_DRIVER_VEHICLE_NAME && requestedFuelMode !== DEFAULT_FUEL_PROCUREMENT_MODE) {
          throw new HttpError(400, 'Kendaraan Ndalem hanya menggunakan Pengisian Standard.');
        }

        const vehicleName = journey.vehicleName as string;
        if (!isDriverVehicleName(vehicleName)) {
          throw new HttpError(409, 'Jenis kendaraan perjalanan tidak valid.');
        }
        const baseFuelAllowance = Math.ceil(Number(journey.baseOperationalCost || 0));
        // Before a report is submitted the route — and so the fuel amount — is
        // unknown; record the chosen mode and let submission place the hold,
        // rather than reserving a meaningless zero against the vehicle balance.
        if (baseFuelAllowance <= 0) {
          transaction.update(journeyRef, {
            fuelProcurementMode: requestedFuelMode,
            fuelModeSelectionRequired: false,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
          return {
            journeyId,
            fuelProcurementMode: requestedFuelMode,
            heldFuelAmount: 0,
            procuredAccumulatedAmount: 0,
            fuelAllowanceForSettlement: 0,
            fuelTotalAllocation: 0,
            fuelBalance: null,
            idempotent: false,
          };
        }
        const balanceVehicles = vehicleName === DEFAULT_DRIVER_VEHICLE_NAME ? [] : [vehicleName];
        const fuelContext = balanceVehicles.length > 0
          ? await createFuelLedgerContext(transaction, balanceVehicles, {
              uid: actor.uid,
              displayName: actor.displayName,
              role: actor.role,
            })
          : null;
        let reservation: FuelReservationRecord;
        if (requestedFuelMode === DEFAULT_FUEL_PROCUREMENT_MODE) {
          reservation = {
            fuelReservationVersion: CURRENT_FUEL_RESERVATION_VERSION,
            fuelReservationId: reservationId,
            fuelReservationState: 'none',
            fuelReservationVehicleName: vehicleName,
            fuelProcurementMode: requestedFuelMode,
            baseFuelAllowance,
            heldFuelAmount: 0,
            procuredAccumulatedAmount: 0,
            fuelReservationBalanceFlagged: false,
            fuelReservationBalanceShortfall: 0,
          };
        } else if (fuelContext) {
          reservation = reserveFuel(fuelContext, {
            journeyId,
            reservationId,
            vehicleName,
            mode: requestedFuelMode,
            baseFuelAllowance,
            reason: 'Reservasi BBM saat pemilihan mode SPJ Piket mandiri',
          });
        } else {
          throw new HttpError(409, 'Saldo BBM kendaraan tidak dapat diproses.');
        }
        const totalOperationalCost =
          (reservation.fuelProcurementMode === 'hold_accumulate'
            ? 0
            : reservation.baseFuelAllowance + reservation.procuredAccumulatedAmount) +
          Number(journey.mealAllowance || 0) +
          Number(journey.tollParkingFee || 0);
        if (fuelContext) flushFuelLedger(fuelContext);
        const selectedFuelFields = reservationFields(reservation);
        transaction.update(journeyRef, {
          ...selectedFuelFields,
          fuelModeSelectionRequired: false,
          totalOperationalCost,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return {
          journeyId,
          fuelProcurementMode: requestedFuelMode,
          ...selectedFuelFields,
          totalOperationalCost,
          fuelBalance: fuelContext && vehicleName !== DEFAULT_DRIVER_VEHICLE_NAME
            ? getBalanceFromContext(fuelContext, vehicleName)
            : null,
          idempotent: false,
        };
      });
      return NextResponse.json(result);
    }

    if (action === 'change_vehicle') {
      requireSopirProfile(actor);
      const journeyId = stringField(body?.journeyId, 'ID perjalanan', 180);
      if (!SAFE_JOURNEY_ID.test(journeyId)) throw new HttpError(400, 'ID perjalanan tidak valid.');
      const journeyRef = adminDb.collection('DriverJourneys').doc(journeyId);
      const result = await adminDb.runTransaction(async (transaction) => {
        const journeySnapshot = await transaction.get(journeyRef);
        if (!journeySnapshot.exists) throw new HttpError(404, 'Perjalanan dinas tidak ditemukan.');
        const journey = journeySnapshot.data()!;
        await assertJourneyPeriodOpen(transaction, payrollPeriodFromJourney(journey));
        if (!canDriverAccessJourney(journey, actor)) {
          throw new HttpError(403, 'Perjalanan dinas ini bukan milik Anda.');
        }
        // Nothing is priced or held on a self-authorized journey until its
        // report is submitted, so a switch only rewrites which vehicle (and,
        // from Ndalem, which fuel mode) submission will price and hold against.
        const plan = planDriverVehicleChange(
          { ...journey, id: journey.id || journeyId },
          { vehicleName: body?.vehicleName, fuelProcurementMode: body?.fuelProcurementMode },
        );
        if (!plan.ok) throw new HttpError(plan.status, plan.message);
        const previousChanges = driverVehicleChangesFrom(journey.driverVehicleChanges);
        if (!plan.changed) {
          return {
            journeyId,
            vehicleName: plan.toVehicle,
            vehicleRate: getDriverVehicleRate(plan.toVehicle),
            fuelProcurementMode: plan.toFuelMode,
            driverVehicleChanges: previousChanges,
            changed: false,
          };
        }
        const change: DriverVehicleChange = {
          fromVehicle: plan.fromVehicle,
          toVehicle: plan.toVehicle,
          fromFuelMode: plan.fromFuelMode,
          toFuelMode: plan.toFuelMode,
          changedAt: new Date().toISOString(),
          changedBy: actor.uid,
          changedByName: actor.displayName || '',
        };
        const driverVehicleChanges = [...previousChanges, change];
        const vehicleRate = getDriverVehicleRate(plan.toVehicle);
        transaction.update(journeyRef, {
          vehicleName: plan.toVehicle,
          vehicleRate,
          fuelProcurementMode: plan.toFuelMode,
          fuelReservationVehicleName: plan.toVehicle,
          fuelModeSelectionRequired: false,
          driverVehicleChanges,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        transaction.create(
          newFinancialAuditRef(),
          buildFinancialAuditRecord(actor, {
            action: 'DRIVER_JOURNEY_VEHICLE_CHANGED',
            entityType: 'DriverJourney',
            entityId: journeyId,
            reason: `Sopir mengganti kendaraan ${plan.fromVehicle} → ${plan.toVehicle}`,
            before: { vehicleName: plan.fromVehicle, fuelProcurementMode: plan.fromFuelMode },
            after: { vehicleName: plan.toVehicle, fuelProcurementMode: plan.toFuelMode },
            metadata: { journeyId, changeCount: driverVehicleChanges.length },
          }),
        );
        return {
          journeyId,
          vehicleName: plan.toVehicle,
          vehicleRate,
          fuelProcurementMode: plan.toFuelMode,
          driverVehicleChanges,
          changed: true,
        };
      });
      return NextResponse.json({
        ...result,
        fuelBalance: result.vehicleName === DEFAULT_DRIVER_VEHICLE_NAME
          ? null
          : await getVehicleFuelBalance(result.vehicleName),
      });
    }

    if (action === 'claim') {
      requireSopirProfile(actor);
      const journeyId = stringField(body?.journeyId, 'ID perjalanan', 180);
      if (!SAFE_JOURNEY_ID.test(journeyId)) throw new HttpError(400, 'ID perjalanan tidak valid.');
      const journeyRef = adminDb.collection('DriverJourneys').doc(journeyId);
      const result = await adminDb.runTransaction(async (transaction) => {
        const activeQuery = adminDb.collection('DriverJourneys').where('employeeId', '==', actor.linkedEmployeeId);
        const [journeySnapshot, activeSnapshot] = await Promise.all([
          transaction.get(journeyRef),
          transaction.get(activeQuery),
        ]);
        if (!journeySnapshot.exists) throw new HttpError(404, 'Perjalanan dinas tidak ditemukan.');
        if (hasClaimedDriverJourney(activeSnapshot.docs.map((journey) => journey.data()))) {
          throw new HttpError(409, 'Anda masih memiliki perjalanan aktif yang belum diselesaikan.');
        }
        const journey = journeySnapshot.data()!;
        await assertJourneyPeriodOpen(
          transaction,
          payrollPeriodFromJourney(journey),
        );
        const status = String(journey.status || '');
        if (status === 'assigned' && journey.assignedTo !== actor.linkedEmployeeId) {
          throw new HttpError(409, 'Perjalanan ini ditugaskan kepada sopir lain.');
        }
        if (!['unassigned', 'open', 'assigned'].includes(status)) {
          throw new HttpError(409, 'Perjalanan ini sudah diambil atau sedang diproses sopir lain.');
        }
        const existingReservation = reservationFromJourney(journey);
        let reservationUpdate: Record<string, unknown> = {};
        if (
          existingReservation &&
          existingReservation.fuelReservationState === 'released' &&
          existingReservation.fuelProcurementMode !== DEFAULT_FUEL_PROCUREMENT_MODE
        ) {
          const vehicleName = existingReservation.fuelReservationVehicleName;
          if (vehicleName === DEFAULT_DRIVER_VEHICLE_NAME || !isDriverVehicleName(vehicleName)) {
            throw new HttpError(409, 'Kendaraan reservasi BBM tidak valid.');
          }
          const fuelContext = await createFuelLedgerContext(transaction, [vehicleName], {
            uid: actor.uid,
            displayName: actor.displayName,
            role: actor.role,
          });
          const reReserved = reserveFuel(fuelContext, {
            journeyId,
            reservationId: `FUEL-${journeyId}-CLAIM-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`,
            vehicleName,
            mode: existingReservation.fuelProcurementMode,
            baseFuelAllowance: existingReservation.baseFuelAllowance,
            reason: 'Reservasi ulang BBM saat klaim ulang perjalanan',
          });
          reservationUpdate = reservationFields(reReserved);
          flushFuelLedger(fuelContext);
        }
        transaction.update(journeyRef, {
          ...reservationUpdate,
          status: 'claimed',
          employeeId: actor.linkedEmployeeId,
          employeeName: actor.displayName,
          claimedBy: actor.uid,
          claimedByName: actor.displayName,
          claimedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return { journeyId, status: 'claimed' };
      });
      return NextResponse.json(result);
    }

    if (action === 'cancel_claim') {
      requireSopirProfile(actor);
      const journeyId = stringField(body?.journeyId, 'ID perjalanan', 180);
      if (!SAFE_JOURNEY_ID.test(journeyId)) throw new HttpError(400, 'ID perjalanan tidak valid.');
      const journeyRef = adminDb.collection('DriverJourneys').doc(journeyId);
      const result = await adminDb.runTransaction(async (transaction) => {
        const journeySnapshot = await transaction.get(journeyRef);
        if (!journeySnapshot.exists) throw new HttpError(404, 'Perjalanan dinas tidak ditemukan.');
        const journey = journeySnapshot.data()!;
        await assertJourneyPeriodOpen(
          transaction,
          payrollPeriodFromJourney(journey),
        );
        if (
          journey.status !== 'claimed' ||
          (journey.employeeId !== actor.linkedEmployeeId && journey.claimedBy !== actor.uid)
        ) {
          throw new HttpError(403, 'Perjalanan ini bukan klaim aktif Anda.');
        }
        const isSelfCreated = isSelfCreatedDriverJourney({ ...journey, id: journey.id || journeyId });
        const reservation = reservationFromJourney(journey);
        const fuelContext = reservation?.fuelReservationState === 'reserved'
          ? await createFuelLedgerContext(transaction, [reservation.fuelReservationVehicleName], {
              uid: actor.uid,
              displayName: actor.displayName,
              role: actor.role,
            })
          : null;
        const releasedReservation = fuelContext && reservation
          ? releaseFuelReservation(fuelContext, reservation, 'Pembatalan klaim perjalanan oleh Sopir', journeyId)
          : reservation;
        if (fuelContext) flushFuelLedger(fuelContext);
        if (isSelfCreated) {
          transaction.delete(journeyRef);
          return { journeyId, status: 'deleted' };
        }
        transaction.update(journeyRef, {
          status: journey.assignedTo ? 'assigned' : 'unassigned',
          employeeId: admin.firestore.FieldValue.delete(),
          employeeName: admin.firestore.FieldValue.delete(),
          claimedBy: admin.firestore.FieldValue.delete(),
          claimedByName: admin.firestore.FieldValue.delete(),
          claimedAt: admin.firestore.FieldValue.delete(),
          ...(releasedReservation ? reservationFields(releasedReservation) : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return { journeyId, status: journey.assignedTo ? 'assigned' : 'unassigned' };
      });
      return NextResponse.json(result);
    }

    if (action === 'save_draft') {
      requireSopirProfile(actor);
      const journeyId = stringField(body?.journeyId, 'ID perjalanan', 180);
      if (!SAFE_JOURNEY_ID.test(journeyId)) throw new HttpError(400, 'ID perjalanan tidak valid.');
      if (!body?.draft || typeof body.draft !== 'object') {
        throw new HttpError(400, 'Data draft perjalanan tidak valid.');
      }
      const draft = body.draft as Record<string, unknown>;
      const draftData: Record<string, unknown> = {};
      if (draft.activityName !== undefined) {
        if (typeof draft.activityName !== 'string' || draft.activityName.length > 180) {
          throw new HttpError(400, 'Nama kegiatan draft tidak valid.');
        }
        draftData.draftActivityName = draft.activityName.trim();
      }
      if (draft.clientUpdatedAt !== undefined) {
        draftData.draftClientUpdatedAt = numberField(draft.clientUpdatedAt, 'Waktu perubahan draft', {
          min: 0, max: Number.MAX_SAFE_INTEGER, integer: true,
        });
      }
      if (draft.isMultiDay !== undefined && typeof draft.isMultiDay !== 'boolean') throw new HttpError(400, 'Status multi-hari tidak valid.');
      const draftIsMultiDay = draft.isMultiDay === true;
      const draftDate = draft.date !== undefined && draft.date !== ''
        ? dateField(draft.date, 'Tanggal draft') : '';
      if (draft.date !== undefined) draftData.draftDate = draftDate;
      if (!draftIsMultiDay && draftDate) {
        draftData.draftDateEnd = draftDate;
      } else if (draft.dateEnd !== undefined) {
        draftData.draftDateEnd = draft.dateEnd === ''
          ? '' : dateField(draft.dateEnd, 'Tanggal selesai draft');
      }
      if (draft.isMultiDay !== undefined) draftData.draftIsMultiDay = draftIsMultiDay;
      for (const [source, target] of [['timeStart', 'draftTimeStart'], ['timeEnd', 'draftTimeEnd']] as const) {
        if (draft[source] !== undefined) {
          // A draft can be incomplete or explicitly cleared without blocking
          // a successful input in a different field. Submission validates times.
          if (typeof draft[source] !== 'string' || draft[source].length > 5) {
            throw new HttpError(400, `${source} tidak valid.`);
          }
          draftData[target] = draft[source].trim();
        }
      }
      if (draft.nightCount !== undefined) {
        draftData.draftNightCount = draftIsMultiDay
          ? numberField(draft.nightCount, 'Jumlah malam', { min: 0, max: 365, integer: true })
          : 0;
      }
      for (const [source, target] of [['ndalemMealMoneyReceived', 'draftNdalemMealMoneyReceived'], ['fuelFee', 'draftFuelFee'], ['tollParkingFee', 'draftTollParkingFee']] as const) {
        if (draft[source] !== undefined) draftData[target] = numberField(draft[source], source, { min: 0, max: MAX_MONEY });
      }
      const normalizeDraftReceipt = (
        feeSource: 'fuelFee' | 'tollParkingFee',
        urlSource: 'fuelReceiptUrl' | 'tollReceiptUrl',
        evidenceSource: 'fuelReceiptEvidence' | 'tollReceiptEvidence',
        urlTarget: 'draftFuelReceiptUrl' | 'draftTollReceiptUrl',
        evidenceTarget: 'draftFuelReceiptEvidence' | 'draftTollReceiptEvidence',
      ) => {
        if (
          draft[feeSource] === undefined &&
          draft[urlSource] === undefined &&
          draft[evidenceSource] === undefined
        ) {
          return;
        }
        const url = typeof draft[urlSource] === 'string'
          ? draft[urlSource].split(',').map((item) => item.trim()).filter(Boolean).join(',')
          : '';
        if (!url) {
          draftData[urlTarget] = '';
          draftData[evidenceTarget] = admin.firestore.FieldValue.delete();
          return;
        }
        draftData[urlTarget] = url.slice(0, 20_000);
        if (draft[evidenceSource] !== undefined) {
          if (!Array.isArray(draft[evidenceSource]) || draft[evidenceSource].length > 20) {
            throw new HttpError(400, `${evidenceSource} tidak valid.`);
          }
          draftData[evidenceTarget] = draft[evidenceSource];
        } else {
          draftData[evidenceTarget] = admin.firestore.FieldValue.delete();
        }
      };
      normalizeDraftReceipt(
        'fuelFee',
        'fuelReceiptUrl',
        'fuelReceiptEvidence',
        'draftFuelReceiptUrl',
        'draftFuelReceiptEvidence',
      );
      normalizeDraftReceipt(
        'tollParkingFee',
        'tollReceiptUrl',
        'tollReceiptEvidence',
        'draftTollReceiptUrl',
        'draftTollReceiptEvidence',
      );
      if (draft.extraActivities !== undefined) {
        if (!Array.isArray(draft.extraActivities) || draft.extraActivities.length > 30) throw new HttpError(400, 'Lokasi tambahan tidak valid.');
        draftData.draftExtraActivities = draft.extraActivities;
      }
      for (const [source, target] of [['calculatedDistanceKm', 'draftCalculatedDistanceKm'], ['calculatedDurationHours', 'draftCalculatedDurationHours']] as const) {
        if (draft[source] !== undefined) draftData[target] = numberField(draft[source], source, { min: 0, max: 10_000 });
      }
      if (draft.startPoint !== undefined) {
        const draftStartPoint = stringField(draft.startPoint, 'Titik awal', 300);
        draftData.draftStartPoint = draftStartPoint;
        draftData.startPoint = draftStartPoint;
      }
      if (draft.mainDestinations !== undefined) {
        // Removing the last stop must also save; final reports still require
        // at least one destination through the submission endpoint.
        const draftMainDestinations = Array.isArray(draft.mainDestinations) && draft.mainDestinations.length === 0
          ? [] : mainDestinationsField(draft.mainDestinations);
        draftData.draftMainDestinations = draftMainDestinations;
        draftData.mainDestinations = draftMainDestinations;
        draftData.draftEndPoint = draftMainDestinations[0] || '';
        draftData.endPoint = draftMainDestinations[0] || '';
      } else if (draft.endPoint !== undefined) {
        draftData.draftEndPoint = stringField(draft.endPoint, 'Tujuan perjalanan', 300);
        draftData.endPoint = draftData.draftEndPoint;
        draftData.draftMainDestinations = [draftData.draftEndPoint];
        draftData.mainDestinations = [draftData.draftEndPoint];
      }
      if (draft.startPointLocation !== undefined) {
        const locationAddress = typeof draftData.startPoint === 'string'
          ? draftData.startPoint
          : (
              draft.startPointLocation === null
                ? ''
                : stringField(draft.startPoint, 'Titik awal', 300)
            );
        const location = journeyLocationField(
          draft.startPointLocation,
          locationAddress,
          'Koordinat titik awal',
        );
        draftData.draftStartPointLocation = location;
        draftData.startPointLocation = location;
      }
      if (draft.mainDestinationLocations !== undefined) {
        const locationAddresses = Array.isArray(draftData.mainDestinations)
          ? draftData.mainDestinations as string[]
          : mainDestinationsField(draft.mainDestinations, draft.endPoint);
        const locations = journeyLocationsField(
          draft.mainDestinationLocations,
          locationAddresses,
          'Koordinat tujuan utama',
        );
        draftData.draftMainDestinationLocations = locations;
        draftData.mainDestinationLocations = locations;
      }

      const journeyRef = adminDb.collection('DriverJourneys').doc(journeyId);
      await adminDb.runTransaction(async (transaction) => {
        const journeySnapshot = await transaction.get(journeyRef);
        if (!journeySnapshot.exists) throw new HttpError(404, 'Perjalanan dinas tidak ditemukan.');
        const journey = journeySnapshot.data()!;
        await assertJourneyPeriodOpen(
          transaction,
          payrollPeriodFromJourney(journey),
        );
        if (
          !['claimed', 'submitted', 'declined'].includes(String(journey.status || '')) ||
          journey.employeeId !== actor.linkedEmployeeId
        ) {
          throw new HttpError(403, 'Draft hanya dapat diubah oleh sopir yang sedang memegang perjalanan.');
        }
        if (
          typeof journey.draftClientUpdatedAt === 'number' &&
          typeof draftData.draftClientUpdatedAt === 'number' &&
          journey.draftClientUpdatedAt > draftData.draftClientUpdatedAt
        ) {
          throw new HttpError(409, 'Draft perjalanan sudah diperbarui dari sesi lain. Muat ulang untuk mengambil perubahan terbaru.');
        }
        transaction.update(journeyRef, {
          ...draftData,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
      return NextResponse.json({ journeyId, saved: true });
    }

    throw new HttpError(400, 'Aksi perjalanan tidak dikenal.');
  } catch (error) {
    if (error instanceof VehicleFuelConflictError) {
      return errorResponse(new HttpError(409, error.message));
    }
    return errorResponse(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'pre_otorisasi');
    requireJourneyManager(actor);

    const { searchParams } = new URL(request.url);
    const requestedJourneyId = searchParams.get('journeyId');
    let journeyId = requestedJourneyId ? requestedJourneyId.trim() : '';

    if (!journeyId) {
      try {
        const body = await request.json();
        if (typeof body?.journeyId === 'string') {
          journeyId = body.journeyId.trim();
        }
      } catch { }
    }

    if (!journeyId || !SAFE_JOURNEY_ID.test(journeyId)) {
      throw new HttpError(400, 'ID perjalanan tidak valid.');
    }

    const journeyRef = adminDb.collection('DriverJourneys').doc(journeyId);

    const result = await adminDb.runTransaction(async (transaction) => {
      const journeySnapshot = await transaction.get(journeyRef);
      if (!journeySnapshot.exists) {
        throw new HttpError(404, 'Perjalanan dinas tidak ditemukan.');
      }

      const journey = journeySnapshot.data()!;
      await assertJourneyPeriodOpen(
        transaction,
        payrollPeriodFromJourney(journey),
      );
      const status = String(journey.status || '');

      if (status === 'claimed') {
        throw new HttpError(
          409,
          'Perjalanan yang sedang aktif jalan tidak dapat dihapus. Batalkan klaim terlebih dahulu.',
        );
      }
      if (status === 'completed') {
        throw new HttpError(
          409,
          'Perjalanan yang sudah selesai tidak dapat dihapus.',
        );
      }

      // Check if there is an ActivityReport linked to this journey
      const activityDocId = typeof journey.activityDocId === 'string' ? journey.activityDocId : null;
      const reportDeletes: Array<{
        reportRef: FirebaseFirestore.DocumentReference;
        indexRef?: FirebaseFirestore.DocumentReference;
      }> = [];
      if (activityDocId) {
        const reportRef = adminDb.collection('ActivityReports').doc(activityDocId);
        const reportSnapshot = await transaction.get(reportRef);
        if (reportSnapshot.exists) {
          // Clean up PekaryaActivityIndex if present
          const reportData = reportSnapshot.data()!;
          const identity = buildPekaryaActivityIdentity(
            String(reportData.employeeId || ''),
            String(reportData.activityDate || ''),
            String(reportData.timeStart || ''),
            reportData.timeEnd ? String(reportData.timeEnd) : undefined,
            String(reportData.activityName || ''),
          );
          const indexRef = adminDb.collection('PekaryaActivityIndexes').doc(identity);
          reportDeletes.push({ reportRef, indexRef });
        }
      } else {
        // Also check if any report has journeyId == journeyId
        const reportQuery = adminDb.collection('ActivityReports').where('journeyId', '==', journeyId);
        const reportSnapshots = await transaction.get(reportQuery);
        reportSnapshots.docs.forEach((doc) => {
          reportDeletes.push({ reportRef: doc.ref });
        });
      }

      const reservation = reservationFromJourney(journey);
      const fuelContext = reservation?.fuelReservationState === 'reserved'
        ? await createFuelLedgerContext(transaction, [reservation.fuelReservationVehicleName], {
            uid: actor.uid,
            displayName: actor.displayName,
            role: actor.role,
          })
        : null;
      if (fuelContext && reservation) {
        releaseFuelReservation(fuelContext, reservation, 'Penghapusan perjalanan sebelum penyelesaian', journeyId);
        flushFuelLedger(fuelContext);
      }

      for (const reportDelete of reportDeletes) {
        transaction.delete(reportDelete.reportRef);
        if (reportDelete.indexRef) transaction.delete(reportDelete.indexRef);
      }

      // Delete the DriverJourney document
      transaction.delete(journeyRef);

      // Add financial audit record
      transaction.create(
        newFinancialAuditRef(),
        buildFinancialAuditRecord(actor, {
          action: 'DRIVER_JOURNEY_DELETED',
          entityType: 'DriverJourney',
          entityId: journeyId,
          reason: 'Penghapusan perjalanan dinas oleh Kepala SatKer / Admin',
          before: journey,
          after: null,
          metadata: { status, journeyId },
        }),
      );

      return { journeyId, deleted: true };
    });

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof VehicleFuelConflictError) {
      return errorResponse(new HttpError(409, error.message));
    }
    return errorResponse(error);
  }
}
