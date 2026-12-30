import { NextRequest, NextResponse } from 'next/server';
import admin, { adminDb, adminStorage } from '@/lib/firebase-admin';
import { canEditEmployeeProfiles } from '@/lib/payroll/roles';
import { buildFinancialAuditRecord, newFinancialAuditRef } from '@/lib/server/audit';
import { errorResponse, HttpError, requireAuthenticatedProfile } from '@/lib/server/auth';
import { assertValidProofFile, sanitizePathSegment } from '@/lib/server/storageUpload';
import { prepareForStorage } from '@/lib/server/storagePrepare';

const KTP_MAX_BYTES = 10 * 1024 * 1024;
const EMPLOYEE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

interface KtpDocument {
  storagePath: string;
  fileName: string;
  contentType: string;
  size: number;
}

function readEmployeeId(value: string | null): string {
  const employeeId = String(value || '').trim();
  if (!EMPLOYEE_ID_PATTERN.test(employeeId)) {
    throw new HttpError(400, 'ID pegawai tidak valid.');
  }
  return employeeId;
}

function employeeCollection(value: string | null): 'Employees_Loyalis' | 'Employees_BlueCollar' {
  if (!value || value === 'loyalis') return 'Employees_Loyalis';
  if (value === 'blue') return 'Employees_BlueCollar';
  throw new HttpError(400, 'Jenis pegawai tidak valid.');
}

async function employee(employeeId: string, collection: 'Employees_Loyalis' | 'Employees_BlueCollar') {
  const ref = adminDb.collection(collection).doc(employeeId);
  const snapshot = await ref.get();
  if (!snapshot.exists) {
    throw new HttpError(404, 'Data pegawai tidak ditemukan.');
  }
  return { ref, snapshot };
}

/**
 * Stores one KTP scan per employee. The file lives in a private path
 * that Storage Rules deny to clients; admins read it only through GET below.
 * The previous scan is kept in Storage so every replacement stays traceable.
 */
export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    if (!canEditEmployeeProfiles(actor.role)) {
      throw new HttpError(403, 'Anda tidak memiliki kewenangan untuk mengunggah KTP pegawai.');
    }
    const form = await request.formData();
    const employeeId = readEmployeeId(String(form.get('employeeId') || ''));
    const file = form.get('file');
    assertValidProofFile(file, KTP_MAX_BYTES, { allowPdf: true });

    const collection = employeeCollection(String(form.get('employeeType') || ''));
    const { ref } = await employee(employeeId, collection);

    const rawName = file.name || 'ktp';
    const dotIndex = rawName.lastIndexOf('.');
    const basePart = dotIndex > 0 ? rawName.slice(0, dotIndex) : rawName;
    const extPart = dotIndex > 0 ? rawName.slice(dotIndex + 1) : '';
    const safeBase = sanitizePathSegment(basePart, 80) || 'ktp';
    const safeExt = sanitizePathSegment(extPart.toLowerCase(), 8);
    const declaredType = file.type ||
      (safeExt === 'pdf' ? 'application/pdf' : 'application/octet-stream');
    const storagePath = `employee_documents/ktp/${employeeId}/${Date.now()}_${safeBase}${safeExt ? `.${safeExt}` : ''}`;

    const { bytes, contentType } = await prepareForStorage(Buffer.from(await file.arrayBuffer()), declaredType, storagePath);
    await adminStorage.bucket().file(storagePath).save(bytes, {
      resumable: false,
      validation: 'crc32c',
      metadata: { contentType, metadata: { uploadedBy: actor.uid } },
    });

    const document: KtpDocument & { uploadedBy: string; uploadedAt: unknown } = {
      storagePath,
      fileName: rawName.slice(0, 200),
      contentType,
      size: bytes.length,
      uploadedBy: actor.uid,
      uploadedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    await ref.update({ 'personal_info.ktp_document': document });

    await newFinancialAuditRef().set(buildFinancialAuditRecord(actor, {
      action: collection === 'Employees_Loyalis' ? 'UPLOAD_LOYALIS_KTP' : 'UPLOAD_PEKARYA_KTP',
      entityType: collection,
      entityId: employeeId,
      reason: 'Unggah KTP pegawai',
      metadata: { contentType, size: bytes.length },
    }));

    return NextResponse.json({
      ok: true,
      fileName: document.fileName,
      contentType,
      size: bytes.length,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Streams the employee's current KTP scan to an authorized admin. */
export async function GET(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    if (!canEditEmployeeProfiles(actor.role)) {
      throw new HttpError(403, 'Anda tidak memiliki kewenangan untuk membuka KTP pegawai.');
    }
    const employeeId = readEmployeeId(request.nextUrl.searchParams.get('employeeId'));
    const collection = employeeCollection(request.nextUrl.searchParams.get('employeeType'));
    const { snapshot } = await employee(employeeId, collection);
    const document = snapshot.get('personal_info.ktp_document') as Partial<KtpDocument> | undefined;
    if (!document?.storagePath) {
      throw new HttpError(404, 'KTP belum diunggah.');
    }

    const [buffer] = await adminStorage.bucket().file(document.storagePath).download();
    const safeName = (document.fileName || 'ktp').replace(/["\r\n]/g, '_');
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': document.contentType || 'application/octet-stream',
        'Content-Disposition': `inline; filename="${safeName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
