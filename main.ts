// Fastest Bulk IBAN Checksum Validator in Node
//
// One pass over the input bytes. Each line is answered from the bytes
// themselves: spaces are skipped, a-z is upper-cased on the fly, and no
// per-line string, regex or BigInt is ever built.
//
// The mod-97 check runs over the rearranged IBAN (first four characters
// moved to the end). Only the suffix (characters 5..end) is accumulated
// while scanning; the moved prefix is six expanded digits (two letters
// as 10-35, then the two check digits), so its contribution is folded
// in at the end:
//
//   total = suffix * 10^6 + prefix        (mod 97)
//   10^6 mod 97 = 27
//   prefix = v1*10^4 + v2*10^2 + check,  10^4 mod 97 = 9, 10^2 mod 97 = 3
//   total mod 97 = (suffixMod*27 + v1*9 + v2*3 + check) mod 97
//
// The accumulator is reduced mod 97 every third suffix character, on a
// countdown, instead of whenever it passes a threshold: comparing the
// accumulator on every character costs more than the occasional extra
// reduction. Three characters grow a reduced accumulator (< 97) by at
// most ((96*100+35)*100+35)*100+35 < 2^30, so it always stays a small
// integer (SMI) in V8 instead of becoming a double; letting it grow
// into a double, even with fewer reductions, is far slower.
//
// A line that is already known to be invalid (fewer than two leading
// ASCII letters, a non-digit in the check digits, a bad character, or
// a 35th stripped character) is skipped with Buffer.indexOf, which
// scans for the line feed natively instead of byte by byte. Bytes of
// non-ASCII letters are all >= 128, classify as invalid below, and can
// never contain a line-feed byte, so skipping stays exact.
//
// require rather than import: with no package.json "type": "module",
// Node then loads this .ts file as CommonJS directly instead of
// detecting and reparsing it as an ES module on every run.

const { readdirSync, readFileSync, writeFileSync } = require('node:fs');

// Byte classification, encoded as multiplier*128 + value so the suffix
// loop needs a single table lookup per byte:
//   digit        -> 10*128 + 0..9
//   ASCII letter -> 100*128 + 10..35   (either case, IBAN value)
//   space -> -2, line feed -> -3, anything else -> -1
// Decoding is code >> 7 for the multiplier and code & 127 for the value.
const cls = new Int32Array(256).fill(-1);
for (let d = 0; d < 10; d++) cls[48 + d] = 1280 + d;
for (let l = 0; l < 26; l++) {
  cls[65 + l] = 12800 + l + 10;
  cls[97 + l] = 12800 + l + 10;
}
cls[32] = -2;
cls[10] = -3;

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const name = readdirSync(inDir)[0];
const buf = readFileSync(inDir + '/' + name);
const n = buf.length;

// Answers are at most 11 bytes per line; the input length is a safe
// first guess and the buffer doubles if a test of mostly empty lines
// ever outgrows it.
let out = Buffer.allocUnsafe(n > 64 ? n : 64);
let o = 0;
let i = 0;

while (i < n) {
  if (o + 11 > out.length) {
    const bigger = Buffer.allocUnsafe(out.length * 2);
    bigger.set(out.subarray(0, o));
    out = bigger;
  }

  let c1 = 88; // 'X'
  let c2 = 88;
  let ok = 0;

  line: {
    // First stripped character must be an ASCII letter.
    while (buf[i] === 32) i++;
    let b = buf[i++];
    let v = cls[b];
    if (v >= 0) v &= 127;
    if (v < 10) {
      if (b !== 10) {
        const j = buf.indexOf(10, i);
        i = j < 0 ? n : j + 1;
      }
      break line;
    }
    const t1 = b >= 97 ? b - 32 : b;
    const v1 = v;

    // Second stripped character likewise; until both are letters the
    // answer stays XX INVALID.
    while (buf[i] === 32) i++;
    b = buf[i++];
    v = cls[b];
    if (v >= 0) v &= 127;
    if (v < 10) {
      if (b !== 10) {
        const j = buf.indexOf(10, i);
        i = j < 0 ? n : j + 1;
      }
      break line;
    }
    c1 = t1;
    c2 = b >= 97 ? b - 32 : b;
    const v2 = v;

    // The two check digits.
    while (buf[i] === 32) i++;
    b = buf[i++];
    v = cls[b];
    if (v >= 0) v &= 127;
    if (v < 0 || v > 9) {
      if (b !== 10) {
        const j = buf.indexOf(10, i);
        i = j < 0 ? n : j + 1;
      }
      break line;
    }
    const checkHi = v;

    while (buf[i] === 32) i++;
    b = buf[i++];
    v = cls[b];
    if (v >= 0) v &= 127;
    if (v < 0 || v > 9) {
      if (b !== 10) {
        const j = buf.indexOf(10, i);
        i = j < 0 ? n : j + 1;
      }
      break line;
    }
    const check = checkHi * 10 + v;

    // Suffix: letters and digits only, spaces anywhere, at most 30 of
    // them (34 stripped characters in all).
    let acc = 0;
    let len = 4;
    let cd = 3; // suffix characters until the next mod-97 reduction
    for (;;) {
      b = buf[i++];
      v = cls[b];
      if (v >= 0) {
        acc = acc * (v >> 7) + (v & 127);
        if (++len === 35) {
          const j = buf.indexOf(10, i);
          i = j < 0 ? n : j + 1;
          break line;
        }
        if (--cd === 0) { acc %= 97; cd = 3; }
      } else if (v === -2) {
        continue;
      } else if (b === 10) {
        break;
      } else {
        const j = buf.indexOf(10, i);
        i = j < 0 ? n : j + 1;
        break line;
      }
    }

    if (len >= 15 && ((acc % 97) * 27 + v1 * 9 + v2 * 3 + check) % 97 === 1) {
      ok = 1;
    }
  }

  out[o] = c1;
  out[o + 1] = c2;
  out[o + 2] = 32;
  if (ok) {
    // "VALID\n"
    out[o + 3] = 86;
    out[o + 4] = 65;
    out[o + 5] = 76;
    out[o + 6] = 73;
    out[o + 7] = 68;
    out[o + 8] = 10;
    o += 9;
  } else {
    // "INVALID\n"
    out[o + 3] = 73;
    out[o + 4] = 78;
    out[o + 5] = 86;
    out[o + 6] = 65;
    out[o + 7] = 76;
    out[o + 8] = 73;
    out[o + 9] = 68;
    out[o + 10] = 10;
    o += 11;
  }
}

writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', out.subarray(0, o));
