import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  digitsOnly,
  npwpToTin,
  readEmployeeNik,
  readEmployeeNpwp,
  resolveEmployeeTin,
  taxIdentityProblems,
} from './employeeTaxIdentity';

const profile = (personal_info: Record<string, unknown>) => ({ personal_info });

describe('employee tax identity', () => {
  it('reads the NPWP from the field Data Pegawai writes', () => {
    assert.equal(readEmployeeNpwp(profile({ tax_id_npwp: '12.345.678.9-012.000' })), '123456789012000');
  });

  it('keeps reading the older NPWP field names', () => {
    assert.equal(readEmployeeNpwp(profile({ npwp: '0123456789012345' })), '0123456789012345');
    assert.equal(readEmployeeNpwp({ npwp: '123456789012000' }), '123456789012000');
  });

  it('skips an empty NPWP field and takes the next one that has digits', () => {
    assert.equal(readEmployeeNpwp(profile({ tax_id_npwp: '', npwp: '123456789012000' })), '123456789012000');
  });

  it('reads the NIK from personal_info or the profile root', () => {
    assert.equal(readEmployeeNik(profile({ nik: '3175 1010 0172 0010' })), '3175101001720010');
    assert.equal(readEmployeeNik({ nik: '3175101001720010' }), '3175101001720010');
    assert.equal(readEmployeeNik(null), '');
  });

  it('treats a number that lost precision as missing instead of a wrong NIK', () => {
    assert.equal(digitsOnly(9_999_999_999_999_999), '');
    assert.equal(digitsOnly(3175101001720010), '3175101001720010');
  });

  it('turns a 15-digit NPWP into a 16-digit TIN with a leading zero', () => {
    assert.equal(npwpToTin('123456789012000'), '0123456789012000');
    assert.equal(npwpToTin('0123456789012000'), '0123456789012000');
    assert.equal(npwpToTin('12345'), null);
  });

  it('prefers a valid NIK, as the DJP converter asks', () => {
    assert.deepEqual(
      resolveEmployeeTin(profile({ nik: '3175101001720010', tax_id_npwp: '123456789012000' })),
      { tin: '3175101001720010', source: 'nik' },
    );
  });

  it('falls back to the NPWP when the NIK is missing or malformed', () => {
    assert.deepEqual(
      resolveEmployeeTin(profile({ nik: '31751010', tax_id_npwp: '123456789012000' })),
      { tin: '0123456789012000', source: 'npwp' },
    );
    assert.equal(resolveEmployeeTin(profile({ nik: '31751010' })), null);
    assert.equal(resolveEmployeeTin(undefined), null);
  });

  it('lists what is wrong with the identity numbers', () => {
    assert.deepEqual(taxIdentityProblems(profile({})), ['nik_missing']);
    assert.deepEqual(taxIdentityProblems(profile({ nik: '123' })), ['nik_invalid']);
    assert.deepEqual(
      taxIdentityProblems(profile({ nik: '3175101001720010', tax_id_npwp: '12345' })),
      ['npwp_invalid'],
    );
    assert.deepEqual(taxIdentityProblems(profile({ nik: '3175101001720010' })), []);
  });
});
