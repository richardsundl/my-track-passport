import {areSupportedValuesEqual, createImmutableSnapshot, validateSupportedValue} from "../storage/records/value-snapshot.mjs";
import {datasetRevision} from "../storage/records/dataset-revision.mjs";

import {canonical,validateProfile} from "../profile.mjs";
import {revisionHash} from "../storage/indexeddb/v21-contract.mjs";
const fields = ["app","kind","version","exportedAt","recordCount","visitRecords","formatRevision","profile","integrity"];

export function validatedRecords(input, validateDomain) {
  validateSupportedValue(input, {allowBlob:false, allowNegativeZero:false});
  const records = createImmutableSnapshot(input);
  datasetRevision(records); // also rejects duplicate IDs
  if (validateDomain(records) !== true) throw Error("Invalid or overlapping activity times.");
  return records;
}

// Keep source tokens on the actual holders until the retained object graph is known.
function parseTokens(text) {
  const holders = new WeakMap();
  const file = JSON.parse(text, function(key, value, context) {
    if (typeof value === "number" && Object.hasOwn(this,key)) {
      if (!holders.has(this)) holders.set(this,new Map());
      holders.get(this).set(key,context?.source);
    }
    return value;
  });
  return {file, token:(object,key)=>holders.get(object)?.get(key)};
}

function requireSourceSupport() {
  try {
    const {file,token} = parseTokens(String.raw`{"n":1,"n":1.00000000000000001,"a":[{"n":1e-400},{"\u006e":1e3},-0,9007199254740991,9007199254740992],"b":{"n":1e-400,"n":1}}`);
    if (token(file,"n")==="1.00000000000000001" && token(file.b,"n")==="1" &&
        token(file.a[0],"n")==="1e-400" && token(file.a[1],"n")==="1e3" &&
        token(file.a,"2")==="-0" && token(file.a,"3")==="9007199254740991" &&
        token(file.a,"4")==="9007199254740992") return;
  } catch { /* file input must fail closed */ }
  throw unsupported();
}
function unsupported() {
  return Object.assign(Error("This browser cannot verify exact backup numbers."),{code:"TOKEN_UNAVAILABLE"});
}

// JSON.parse already checked syntax. Compare bounded decimal units, never expand an arbitrary exponent.
function exactUnits(source, scale) {
  if (source.startsWith("-")) return null;
  const [coefficient,power="0"] = source.toLowerCase().split("e");
  const [whole,fraction=""] = coefficient.split(".");
  const digits = (whole + fraction).replace(/^0+/,"");
  if (!digits) return "0";
  const shift = Number(power) - fraction.length + scale;
  const length = digits.length + shift;
  if (length < 1 || length > 16 || /[1-9]/.test(digits.slice(length))) return null;
  const units = digits.slice(0,length).padEnd(length,"0");
  return length === 16 && units > "9007199254740991" ? null : units;
}

function checkNumbers({file,token}) {
  function check(holder,key,scale=0) {
    if (!holder || !Object.hasOwn(holder,key) || typeof holder[key] !== "number") return;
    const source = token(holder,key);
    if (typeof source !== "string") throw unsupported();
    const units = exactUnits(source,scale);
    if (units === null || !Number.isFinite(holder[key]) || units !== exactUnits(String(holder[key]),scale))
      throw Error("Invalid exact numeric value for " + key);
  }
  check(file,"formatRevision"); check(file,"version"); check(file,"recordCount");
  if (!Array.isArray(file?.visitRecords)) return;
  for (const visit of file.visitRecords) {
    check(visit,"distanceMetres"); check(visit,"durationSeconds");
    if (Array.isArray(visit?.events)) for (const event of visit.events) {
      check(event,"distanceMetres"); check(event,"resultCentiseconds");
      check(event,"resultDistanceMetres",event?.eventType==="field" ? 2 : 0);
    }
    if (Array.isArray(visit?.extraRuns)) for (const run of visit.extraRuns) {
      check(run,"distanceMetres"); check(run,"durationSeconds");
    }
  }
}

export function parseBusinessBackup(text, validateDomain) {
  requireSourceSupport();
  const parsed = parseTokens(text);
  checkNumbers(parsed);
  return verifyBusinessFile(parsed.file,validateDomain);
}

// No external string or mode switch: this operation constructs its own file.
export async function encodeVerifiedBackup(records, exportedAt, validateDomain, profile) {
  const payload={formatRevision:3,profile:validateProfile(profile),app:"My Track Passport",kind:"BUSINESS_BACKUP",version:21,
    exportedAt,recordCount:records.length,visitRecords:records};
  const integrity={algorithm:"SHA-256",digest:await revisionHash(canonical(payload))};
  const text=JSON.stringify({...payload,integrity},null,2);
  const decoded = await verifyBusinessFile(JSON.parse(text),validateDomain);
  if (decoded.exportedAt !== exportedAt || canonical(decoded.profile)!==canonical(profile) || datasetRevision(decoded.records)!==datasetRevision(records) ||
      !areSupportedValuesEqual(decoded.records,records,{allowBlob:false})) throw Error("Export verification failed.");
  return text;
}

async function verifyBusinessFile(file,validateDomain) {
  if (file && (file.kind === "DIAGNOSTIC_ONLY" || Object.hasOwn(file,"diagnosticFormatVersion"))) {
    throw Error("A diagnostic file is not a business backup.");
  }
  if (!file || typeof file !== "object" || Array.isArray(file) ||
      Object.keys(file).length !== fields.length || !fields.every(key => Object.hasOwn(file,key)) ||
      file.app !== "My Track Passport" || file.kind !== "BUSINESS_BACKUP" || file.version !== 21 ||
      typeof file.exportedAt !== "string" || !Number.isFinite(Date.parse(file.exportedAt)) ||
      new Date(file.exportedAt).toISOString() !== file.exportedAt ||
      !Array.isArray(file.visitRecords) || Object.is(file.recordCount,-0) ||
      file.recordCount !== file.visitRecords.length) {
    throw Error("Expected a v21 business backup with a valid date and matching record count.");
  }
  const {integrity,...payload}=file;
  if(file.formatRevision!==3||integrity?.algorithm!=="SHA-256"||Object.keys(integrity).length!==2||
     await revisionHash(canonical(payload))!==integrity.digest)throw Error("Invalid backup digest or revision");
  return Object.freeze({profile:createImmutableSnapshot([validateProfile(file.profile)])[0],exportedAt:file.exportedAt, records:validatedRecords(file.visitRecords,validateDomain)});
}
