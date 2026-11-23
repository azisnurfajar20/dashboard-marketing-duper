import test from 'node:test';
import assert from 'node:assert/strict';
import { nextSchoolId, schoolOwnerOptions } from '../src/utils/record-options.mjs';

const schools = ids => ids.map(id => ({ id }));
test('school ID uses the greatest source suffix, not row count, order or missing gaps', () => {
  assert.equal(nextSchoolId(schools(['SCH0003', 'SCH0188', 'SCH0009'])), 'SCH0189');
});
test('school ID preserves literal prefix and padding and grows past the existing width', () => {
  assert.equal(nextSchoolId(schools(['school-0008', 'school-0009'])), 'school-0010');
  assert.equal(nextSchoolId(schools(['SCH9999'])), 'SCH10000');
  assert.equal(nextSchoolId(schools(['008', '010'])), '011');
});
test('school ID does not lose precision beyond the JavaScript safe integer limit', () => {
  assert.equal(nextSchoolId(schools(['SCH9007199254740992'])), 'SCH9007199254740993');
});
test('school ID ignores legacy nonsequential IDs without repairing invalid literals', () => {
  const data = schools(['SCH0188', 'legacy-school', 'SCH-123e4567-e89b-42d3-a456-426614174999', ' SCH9999', 'S'.repeat(121)]);
  const before = structuredClone(data);
  assert.equal(nextSchoolId(data), 'SCH0189');
  assert.deepEqual(data, before);
});
test('school ID refuses ambiguous source prefixes instead of choosing a counter arbitrarily', () => {
  assert.equal(nextSchoolId(schools(['SCH001', 'XYZ002'])), '');
  assert.equal(nextSchoolId(schools(['legacy-school'])), '');
  assert.equal(nextSchoolId(schools(['S' + '9'.repeat(119)])), '');
});
test('empty school source starts at the existing project convention', () => {
  assert.equal(nextSchoolId([]), 'SCH0001');
});
test('owner dropdown values are sourced, unique, sorted, optional and do not mutate the source', () => {
  const data = [{ owner: 'Dina' }, { owner: '' }, { owner: 'Bima' }, { owner: 'Dina' }, {}, { owner: '  ' }];
  const before = structuredClone(data);
  assert.deepEqual(schoolOwnerOptions(data), ['Bima', 'Dina']);
  assert.deepEqual(data, before);
  assert.deepEqual(schoolOwnerOptions([]), []);
});
