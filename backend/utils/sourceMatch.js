import fs from "fs";

// Identity of a file or folder that survives a rename. Inode numbers are
// reused, so the creation time is part of the identity. Returns null on
// filesystems that do not report both.
const getSourceId = (filePath) => {
  const { ino, birthtimeNs } = fs.statSync(filePath, { bigint: true });
  return ino && birthtimeNs ? `${ino}:${birthtimeNs}` : null;
};

// Pairs database records with entries on disk: unchanged names first, then
// renamed entries by identity, which must be unambiguous. Records saved before identities were stored fall
// back to the given predicates.
const matchSources = (records, entries, isSameName, fallbacks = []) => {
  const matches = new Map();
  const freeRecords = new Set(records);
  const freeEntries = new Set(entries);

  const claim = (isMatch) => {
    const entriesByRecord = new Map();
    const claimCount = new Map();

    for (const record of freeRecords) {
      const candidates = [...freeEntries].filter((e) => isMatch(record, e));
      entriesByRecord.set(record, candidates);
      candidates.forEach((e) =>
        claimCount.set(e, (claimCount.get(e) || 0) + 1),
      );
    }

    for (const [record, candidates] of entriesByRecord) {
      if (candidates.length !== 1 || claimCount.get(candidates[0]) !== 1) {
        continue;
      }
      matches.set(record, candidates[0]);
      freeRecords.delete(record);
      freeEntries.delete(candidates[0]);
    }
  };

  for (const entry of entries) {
    const record = [...freeRecords].find((r) => isSameName(r, entry));
    if (!record) continue;
    matches.set(record, entry);
    freeRecords.delete(record);
    freeEntries.delete(entry);
  }
  claim((record, e) => record.sourceId && record.sourceId === e.sourceId);
  fallbacks.forEach((isMatch) =>
    claim((record, e) => !record.sourceId && isMatch(record, e)),
  );

  return matches;
};

// True when at least half of the known names are still present on disk.
const hasMostNames = (knownNames, currentNames) => {
  const current = new Set(currentNames);
  const kept = knownNames.filter((name) => current.has(name)).length;
  return kept > 0 && kept * 2 >= knownNames.length;
};

export { getSourceId, matchSources, hasMostNames };
