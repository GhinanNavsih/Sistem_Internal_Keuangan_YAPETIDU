# Storage costs

Goal: Firebase Storage costs nothing, now and later. The free allowance is 5 GB stored, 5,000 uploads, 50,000 downloads and 100 GB of data sent per month, **per billing account** (not per project). Deleted or replaced files are still counted for 7 days (soft delete).

## Upload limits (`src/lib/storagePolicy.ts`)

| Files | Limit |
|---|---|
| Satpam shift, activity and facility photos | 250 KB |
| Other images (letters, receipts, KTP, reports) | 1 MB |
| PDF | 2 MB, refused above that |

`prepareForStorage` (`src/lib/server/storagePrepare.ts`) shrinks or refuses on the server. **Every new upload path must call it**; `saveUploadedFile` already does. `payslips` and `attendance-imports` are exempt.

## Shrinking files already stored

`tsx scripts/shrinkStorageImages.ts` (dry run), `--apply` to run. Originals go to `~/SAKU-storage-backup/originals` with a `manifest.jsonl`. Path and download token are unchanged.

## Archiving (monthly, once the dashboard meter warns at 4 GB or files pass 7 months)

```
npx tsx scripts/archiveStorageFiles.ts
npx tsx scripts/archiveStorageFiles.ts --apply --dest="<Google Drive or external disk folder>"
```

Files older than 7 months are copied out, checked, and replaced by a small "diarsipkan" notice, so links and PDF exports keep working. KTP scans are never archived. The script stays within the free upload count, so a large backlog takes more than one month.

To restore one file, upload the copy from the archive over the same path, keeping the metadata in `manifest.jsonl`.

## Not automatic

- A budget alert must be set by whoever manages the billing account (Billing → Budgets & alerts). It warns; it does not stop charges.
