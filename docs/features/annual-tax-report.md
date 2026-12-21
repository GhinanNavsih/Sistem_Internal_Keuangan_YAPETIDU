# Pajak Tahunan (BPA1 for Coretax)

## What it is

The yearly PPh Pasal 21 report to DJP for Loyalis: one **Bukti Pemotongan A1 (BPA1)** per employee for the final tax period (December, or the month a Loyalis leaves). Page: `/dashboard/pajak-tahunan` (Sidebar: Pajak Tahunan). Super Admin and Badan Keuangan (`ANNUAL_TAX_REPORT_ROLES`, same as `FINANCE_ROLES`) open it; `/api/payroll/bpa1` enforces the same roles.

The page reads the **sealed** final-period slips and offers two downloads, XML and Excel. It writes nothing.

## How the numbers are built

- **Source.** Slips with `taxMethod: 'pph21_final'` in `PayrollSlipStates` (top-level fields survive locking), one per employee and tax year. The final calculation itself is `calculateFinalPph21` in `src/lib/payroll/payrollTax.ts`; Finance enters its yearly inputs under **Pajak** on the slip (months worked, gross before the final period, JHT/pension contributions, zakat, PPh 21 already withheld).
- **Total gross** = `finalPph21.priorGross` + the slip's `pph21Gross`. That total is authoritative.
- **Split into the converter's columns** (`Gaji`, `Tunjangan Lainnya / Lembur`, `Honorarium`, `Asuransi`, `Tantiem, Bonus, Gratifikasi, THR`) by reading the earnings rows of the year's sealed slips (`classifyBpa1Earning` in `bpa1.ts`). Unearned attendance pay (`Potongan Presensi`, `Potongan Bonus Presensi`) is netted first. **Gaji is the remainder**, so the columns always add up to the total, and it also absorbs the employer's BPJS Ketenagakerjaan allowance (`T. BPJS TK`), which is one bundled row. Where each real row goes: salary rows (Gaji Pokok, T. Keluarga, T. Fungsional, Kepangkatan, Instruksional, T. Hari Tua, Presensi, Struktural, Tunjangan Jabatan) → Gaji; Beras, Piket, Lembur, Bonus Presensi, Subsidi Transport → Tunjangan Lainnya; `T. BPJS KES` and the separate JKK/JKM rows → Asuransi; THR, Bonus Triwulan, Bonus Rekommendasi, Reward → Tantiem/Bonus/THR; Kelebihan Jam Mengajar and Vakasi → Honorarium. **Any other label is filed under Honorarium** (every Loyalis row outside the fixed slip rows is a per-event payment, named after the event) and listed in the CATATAN sheet, so a new kind of row that belongs elsewhere shows up there. The split only shapes how the income is presented on the BPA1; Coretax adds the columns together before it computes the tax.
- **Fixed values**: pegawai tetap (`21-100-01`), WNI, no gross-up, no Tunjangan PPh, no Natura, no previous BPA1, no tax facility, `PPh Pasal 21` = 0.
- **Months.** `TaxPeriodMonthEnd` is the final slip's month, `TaxPeriodMonthStart` = end − months worked + 1. `FullYear` when that is 1–12, else `PartialYear`. `Annualized` is never emitted.
- **Identity.** `CounterpartTin` is the 16-digit NIK (DJP's converter asks for NIK); an NPWP stands in when the NIK is missing or malformed (15 digits get a leading `0`). Both are read by `employeeTaxIdentity.ts`, which the monthly Coretax export shares.
- **Withholder** (Pemotong): name, NPWP and NITKU on the page, kept in the same `localStorage` keys as the monthly Coretax dialog (`coretax_withholder_*`). The NPWP must equal the NPWP that signs in to Coretax.

## Files

- `src/lib/payroll/bpa1.ts`: pure rules (`buildBpa1Report`, `classifyBpa1Earning`, `checkLoyalisIdentities`). Tests: `bpa1.test.ts`.
- `src/lib/payroll/bpa1Export.ts`: DJP column list (`BPA1_FIELDS`), XML order (`BPA1_XML_SEQUENCE`), `generateBpa1Xml`, `bpa1RowProblems`, withholder checks. Tests: `bpa1Export.test.ts`.
- `src/lib/payroll/employeeTaxIdentity.ts`: NIK/NPWP readers. Tests: `employeeTaxIdentity.test.ts`.
- `src/utils/generateBpa1Xlsx.ts`: workbook with `DATA` (the converter's exact layout), `PEMERIKSAAN` (SAKU's own annual calculation to compare with Coretax) and `CATATAN` (steps, unknown labels, employees held back).
- `src/lib/server/bpa1Data.ts`: read-only loader. `src/app/api/payroll/bpa1/route.ts`: `GET ?year=`.

## The DJP file format

Taken from DJP's own "BPA1 Excel to XML" converter and XML template (pajak.go.id, Template XML dan Converter Excel ke XML; template dated 2024-11-23). The XML (`A1Bulk` → `ListOfA1` → `A1`) is generated directly. It was checked with `xmllint --schema` against the XSD embedded in that converter (`xl/xmlMaps.xml` inside the `.xlsx`), including a run over real slip data; re-check it the same way whenever DJP publishes a new template. An `xsd:sequence` is strict about element order, which differs from the Excel column order for Posisi, Kode Objek Pajak and Status Bukti Potong; `BPA1_XML_SEQUENCE` is the XML order and a test pins both.

The converter only runs in Excel for Windows (Developer → Export → XML). The XML from SAKU skips it.

## What Finance must know

- **BPMP first.** The converter says to fill `PPh Pasal 21 Yang Telah Dipotong` with 0: Coretax takes PPh 21 for the earlier months from the BPMP slips already issued. If a month's BPMP is missing in Coretax, its tax is missing from the BPA1 too, even when SAKU's slips show it. SAKU's monthly export (Payroll Bulanan → Cetak Coretax) writes those BPMP files in DJP's own format; see `payroll-library.md`.
- **Coretax recomputes.** It works out biaya jabatan, PTKP and tax from the components; SAKU's figures are only a cross-check (sheet `PEMERIKSAAN`, and the detail dialog). Test 2–3 employees in Coretax and compare before uploading everyone.
- **Part-year employees** (`PartialYear`): SAKU deducts the full annual PTKP, as the Loyalis final calculation does. How Coretax treats a partial year was not confirmable from DJP's published material, so compare those first.
- **Not covered.** Loyalis who left before December 2026 have no `pph21_final` slip (the automatic TER and final calculation start in December 2026), so they are not on this page. Pekarya pay a flat 5% and file nothing here.
- **Due dates** (general rule, check current DJP rulings): SPT Masa PPh 21 for the final period by the 20th of the next month; BPA1 to the employee by the end of January, and within a month after an employee leaves.

## The page

- Tabs: **Siap diekspor** (sealed, complete rows), **Belum siap** (final slip exists but is not sealed, has no Pajak inputs, no stored PPh 21 gross, or no usable NIK/NPWP), **NIK dan NPWP** (every active Loyalis, `personal_info.status === 'AKTIF'`: who would be held back, exported with the NPWP instead, or has a malformed NPWP; an empty NPWP alone is not flagged because the NIK is what Coretax takes).
- A row marked **Periksa** exports normally; the warning explains what to compare (BPJS breakdown pending or estimated, tax on the slip differing from the recalculation, earlier slips not sealed, part-year, fallback identity).
- Before the December close nothing is sealed, so the NIK dan NPWP tab is the useful one: fix the numbers in Data Pegawai first.
