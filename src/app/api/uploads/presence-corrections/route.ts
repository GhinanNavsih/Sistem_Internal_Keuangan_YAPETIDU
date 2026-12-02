import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, HttpError, requireAuthenticatedProfile } from '@/lib/server/auth';
import { assertValidProofFile, saveUploadedFile, sanitizePathSegment } from '@/lib/server/storageUpload';

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAuthenticatedProfile(request);
    const form = await request.formData();
    const employeeId = String(form.get('employeeId') || '').trim();
    const file = form.get('file');

    if (!/^[A-Za-z0-9_-]{1,128}$/.test(employeeId)) {
      throw new HttpError(400, 'ID pegawai wajib diisi.');
    }
    assertValidProofFile(file, 5 * 1024 * 1024, { allowAnyFile: true });

    const isOwner = Boolean(actor.linkedEmployeeId) && actor.linkedEmployeeId === employeeId;
    if (actor.role !== 'loyalis_admin' && !isOwner) {
      throw new HttpError(403, 'Anda tidak memiliki kewenangan untuk mengunggah berkas ini.');
    }

    const rawName = file.name || 'bukti';
    const dotIndex = rawName.lastIndexOf('.');
    const basePart = dotIndex > 0 ? rawName.slice(0, dotIndex) : rawName;
    const extPart = dotIndex > 0 ? rawName.slice(dotIndex + 1) : '';
    const safeName = sanitizePathSegment(basePart) || 'bukti';
    const safeExt = sanitizePathSegment(extPart.toLowerCase(), 16);
    const storagePath = safeExt
      ? `presence_corrections/${employeeId}/${Date.now()}_${safeName}.${safeExt}`
      : `presence_corrections/${employeeId}/${Date.now()}_${safeName}`;
    const contentType =
      file.type || (safeExt === 'pdf' ? 'application/pdf' : 'application/octet-stream');
    const url = await saveUploadedFile(storagePath, file, actor.uid, { contentType });
    return NextResponse.json({ url });
  } catch (error) {
    return errorResponse(error);
  }
}
