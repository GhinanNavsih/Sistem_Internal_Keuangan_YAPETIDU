# Payroll calculation

## Payroll Calculation Logic

### White-collar salary (`src/utils/payrollLogic.ts`, pure logic split into `src/lib/payroll/salaryMatrix.ts` so it's importable from API routes without the client SDK)

1. **Gaji Pokok (Base Salary)**: `calculateGapok()`. Years of service from `joinDate`/`dateRecognized`, adjusted forward to the 5th of the target payslip month, mapped to the active `SalaryMatrix_WhiteCollar` version with lower-bound clamping.
2. **Tunjangan Keluarga**: Spouse 5% of Gapok; children SD 5% / SLTP 7.5% / SLTA 10% / PT 12.5%.
   - An SD child is entered by **birth date** (`birth_date`, mirrored into `enrolled_at` as the allowance start): paid from birth, so a child not yet in school counts, and it stops in the month of the 13th birthday (`stageGraduationDate` in `familyAllowance.ts`, same month-end rule as graduation). Older SD rows saved with a masuk date and no `birth_date` keep ending at masuk + 6 years. The employee request page (`/employee/family-allowance`) asks for the birth date and an akta/KK proof for SD.
3. **Tunjangan Fungsional**: matches a 6-char standardized `educationLevel` prefix in `SalaryMatrix_Functional`.
4. **Tunjangan Struktural**: multi-position stacking — highest position 100%, subsequent positions 50% each.
5. **Tunjangan Hari Tua**: flat 10% of Gapok.
6. **Tunjangan BPJS**: from `bpjs.t_bpjs_tk` / `bpjs.t_bpjs_kes`.
7. **Beras**: `salaryProfile.tunjanganBeras`.
8. **Presensi & Bonus Presensi** (Loyalis; rules in `src/lib/payroll/loyalisPresencePay.ts`, `loyalisPresenceAmounts`):
   - **October 2026 rule, restored from December 2026 onward.** Presensi is `Round(Working Days × Expected Hours × Rp 1.650)` and Bonus Presensi is Rp 250.000. Drafts show both earnings in full before attendance is imported.
   - After import, Potongan Presensi is `Round(Absence Minutes / 60 × Rp 1.650)` and Potongan Bonus Presensi is the deduction for Strata 1–5 (Rp 0 / 100.000 / 150.000 / 200.000 / 250.000). When an employee is missing from an imported roster, both earnings and both deductions are zero.
   - November 2026 originally calculated drafts with net attendance earnings. Its corrected locked slips display the full earnings and separate deductions from the saved snapshots.
   - The Presensi Loyalis page shows the roster total against everyone present every working day and on time (**Selisih Terhadap Kehadiran Ideal**, `summarizeLoyalisPresenceDelta`).
