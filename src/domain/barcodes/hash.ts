const utf8Encoder = new TextEncoder();

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function isPrime(candidate: number): boolean {
  for (let divisor = 2; divisor * divisor <= candidate; divisor += 1) {
    if (candidate % divisor === 0) return false;
  }
  return true;
}

const initialState: readonly number[] = (() => {
  const words: number[] = [];
  for (let candidate = 2; words.length < 8; candidate += 1) {
    if (!isPrime(candidate)) continue;
    words.push(Math.floor((Math.sqrt(candidate) % 1) * 0x1_0000_0000));
  }
  return words;
})();

const roundConstants: readonly number[] = (() => {
  const words: number[] = [];
  for (let candidate = 2; words.length < 64; candidate += 1) {
    if (!isPrime(candidate)) continue;
    words.push(Math.floor((Math.cbrt(candidate) % 1) * 0x1_0000_0000));
  }
  return words;
})();

/**
 * Synchronous, zero-dependency SHA-256 digest returning lowercase hex.
 * Used for deterministic content-derived identifiers across browser, Worker,
 * and pure-domain environments without async SubtleCrypto plumbing.
 */
export function sha256Hex(input: string): string {
  const bytes = utf8Encoder.encode(input);
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const buffer = new Uint8Array(paddedLength);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;

  const view = new DataView(buffer.buffer);
  const highBits = Math.floor(bitLength / 0x1_0000_0000);
  const lowBits = bitLength >>> 0;
  view.setUint32(paddedLength - 8, highBits, false);
  view.setUint32(paddedLength - 4, lowBits, false);

  let h0 = initialState[0]!;
  let h1 = initialState[1]!;
  let h2 = initialState[2]!;
  let h3 = initialState[3]!;
  let h4 = initialState[4]!;
  let h5 = initialState[5]!;
  let h6 = initialState[6]!;
  let h7 = initialState[7]!;

  const schedule = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      schedule[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = schedule[i - 15]!;
      const w2 = schedule[i - 2]!;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      schedule[i] = (schedule[i - 16]! + s0 + schedule[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + roundConstants[i]! + schedule[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

export function stableHashHex(input: string, length = 24): string {
  return sha256Hex(input).slice(0, length);
}
