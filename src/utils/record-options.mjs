// Suggestions use the complete, frozen Google-source snapshot supplied to the
// form. They are not ID reservations; the server still checks its fresh revision.
const uuidSuffix = /(?:^|[-_])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function nextSchoolId(schools = []) {
  if (!schools.length) return 'SCH0001';
  const sequences = new Map();
  for (const school of schools) {
    const id = school.id;
    if (typeof id !== 'string' || id !== id.trim() || id.length > 120 || /[\u0000-\u001f\u007f]/.test(id) || uuidSuffix.test(id)) continue;
    const match = /^(.*?)([0-9]+)$/.exec(id);
    if (!match) continue;
    const suffixes = sequences.get(match[1]) || [];
    suffixes.push(match[2]); sequences.set(match[1], suffixes);
  }
  if (sequences.size !== 1) return '';
  const [prefix, suffixes] = sequences.entries().next().value;
  let largest = 0n, width = 0;
  for (const suffix of suffixes) {
    const value = BigInt(suffix);
    if (value > largest) largest = value;
    width = Math.max(width, suffix.length);
  }
  const next = prefix + String(largest + 1n).padStart(width, '0');
  return next.length <= 120 ? next : '';
}

export function schoolOwnerOptions(schools = []) {
  return [...new Set(schools.map(school => school.owner).filter(value => typeof value === 'string' && value.trim()))]
    .sort((a, b) => a.localeCompare(b, 'id'));
}
