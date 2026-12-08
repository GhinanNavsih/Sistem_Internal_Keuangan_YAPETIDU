import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import admin, { adminDb } from '@/lib/firebase-admin';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import { hasSatkerHeadLoyalisAccess } from '@/lib/payroll/roles';
import { errorResponse, HttpError, requireAuthenticatedProfile, requireSatkerHeadPage } from '@/lib/server/auth';
import { satkerPeerUids } from '@/lib/server/satkerMaster';
import { readLivePayrollPeriod } from '@/lib/server/payrollPeriod';

export const dynamic = 'force-dynamic';

// Not the client helper of the same shape: that module pulls in the browser Firebase SDK.
const newId = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    requireSatkerHeadPage(actor, 'kegiatan_satker');
    const satkerPeers = new Set(await satkerPeerUids(actor));
    if (!['super_admin', 'finance_verifier'].includes(actor.role) && !hasSatkerHeadLoyalisAccess(actor)) {
      throw new HttpError(403, 'Akun ini tidak memiliki akses proposal kegiatan.');
    }

    const raw = await request.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new HttpError(400, 'Perintah pemindahan proposal tidak valid.');
    }

    const { proposalId } = raw;
    if (typeof proposalId !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/.test(proposalId)) {
      throw new HttpError(400, 'Parameter pemindahan proposal tidak valid.');
    }

    const isFinance = actor.role === 'super_admin' || actor.role === 'finance_verifier';
    const sourceRef = adminDb.collection('ProposalKegiatan').doc(proposalId);

    const result = await adminDb.runTransaction(async (tx) => {
      const sourceSnap = await tx.get(sourceRef);

      if (!sourceSnap.exists) {
        throw new HttpError(404, 'Proposal asal tidak ditemukan.');
      }

      const before = sourceSnap.data()!;
      if (!isFinance && !satkerPeers.has(before.submittedBy)) {
        throw new HttpError(403, 'Proposal ini bukan milik SatKer Anda.');
      }

      if (!['proposal_draft', 'proposal_submitted'].includes(before.status)) {
        throw new HttpError(
          409,
          'Hanya proposal yang belum disetujui (draft atau antrean) yang dapat dipindahkan ke periode lain.',
        );
      }

      // Decided here, not by the browser: it depends on which periods are closed.
      const targetPeriod = await readLivePayrollPeriod(tx);
      if (before.period === targetPeriod) {
        throw new HttpError(409, 'Proposal sudah berada di periode berjalan.');
      }

      let nextQueueNumber = before.proposalQueueNumber;
      if (before.status === 'proposal_submitted') {
        const counterRef = adminDb.collection('ProposalKegiatanQueueCounters').doc(targetPeriod);
        const [counter, existingTarget] = await Promise.all([
          tx.get(counterRef),
          tx.get(adminDb.collection('ProposalKegiatan').where('period', '==', targetPeriod)),
        ]);
        nextQueueNumber =
          Math.max(
            Number(counter.data()?.lastNumber || 0),
            ...existingTarget.docs.map((doc) => Number(doc.data().proposalQueueNumber || 0)),
          ) + 1;
        tx.set(counterRef, { lastNumber: nextQueueNumber }, { merge: true });
      }

      const newProposalId = `${targetPeriod}_${newId('prop')}`;
      const newRef = adminDb.collection('ProposalKegiatan').doc(newProposalId);

      const newProposalData = {
        ...before,
        id: newProposalId,
        period: targetPeriod,
        status: before.status,
        revision: 1,
        lastWriteActorUid: actor.uid,
        lastWriteId: newId('prop_move'),
        movedFromProposalId: proposalId,
        movedFromPeriod: before.period,
        ...(nextQueueNumber !== undefined ? { proposalQueueNumber: nextQueueNumber } : {}),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      tx.set(newRef, newProposalData);
      tx.delete(sourceRef);

      const auditRef = newFinancialAuditRef();
      tx.create(
        auditRef,
        buildFinancialAuditRecord(actor, {
          action: 'PROPOSAL_KEGIATAN_MOVE_PERIOD',
          entityType: 'ProposalKegiatan',
          entityId: newProposalId,
          requestId: newId('audit'),
          reason: `Memindahkan draft proposal "${before.reportName || ''}" dari periode ${before.period} ke periode ${targetPeriod}`,
          before: {
            proposalId,
            period: before.period,
            status: before.status,
            reportName: before.reportName,
          },
          after: {
            proposalId: newProposalId,
            period: targetPeriod,
            status: before.status,
            reportName: before.reportName,
          },
          metadata: {
            sourceProposalId: proposalId,
            sourcePeriod: before.period,
            targetPeriod,
          },
        }),
      );

      return {
        success: true,
        newProposalId,
        targetPeriod,
        reportName: before.reportName || '',
      };
    });

    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
