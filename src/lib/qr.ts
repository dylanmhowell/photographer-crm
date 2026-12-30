/**
 * Zero-dependency ISO/IEC 18004 QR code encoder (Byte mode, Error Correction Level M,
 * Versions 1–15) rendered directly to an inline SVG string on the server.
 *
 * Used for TOTP authenticator setup so MFA secrets never leave the server to any
 * third-party QR image service.
 */

// Version 1..15 specs for Error Correction Level M:
// [totalCodewords, ecCodewordsPerBlock, group1Blocks, group1DataCodewords, group2Blocks, group2DataCodewords, alignmentCenters]
type VersionSpec = {
  version: number;
  size: number;
  dataCapacityBytes: number;
  ecPerBlock: number;
  blocks: { count: number; dataCw: number }[];
  alignment: number[];
};

const VERSION_SPECS_M: VersionSpec[] = [
  { version: 1, size: 21, dataCapacityBytes: 14, ecPerBlock: 10, blocks: [{ count: 1, dataCw: 16 }], alignment: [] },
  { version: 2, size: 25, dataCapacityBytes: 26, ecPerBlock: 16, blocks: [{ count: 1, dataCw: 28 }], alignment: [6, 18] },
  { version: 3, size: 29, dataCapacityBytes: 42, ecPerBlock: 26, blocks: [{ count: 1, dataCw: 44 }], alignment: [6, 22] },
  { version: 4, size: 33, dataCapacityBytes: 62, ecPerBlock: 18, blocks: [{ count: 2, dataCw: 32 }], alignment: [6, 26] },
  { version: 5, size: 37, dataCapacityBytes: 84, ecPerBlock: 24, blocks: [{ count: 2, dataCw: 43 }], alignment: [6, 30] },
  { version: 6, size: 41, dataCapacityBytes: 106, ecPerBlock: 16, blocks: [{ count: 4, dataCw: 27 }], alignment: [6, 34] },
  { version: 7, size: 45, dataCapacityBytes: 122, ecPerBlock: 18, blocks: [{ count: 4, dataCw: 31 }], alignment: [6, 22, 38] },
  { version: 8, size: 49, dataCapacityBytes: 152, ecPerBlock: 22, blocks: [{ count: 2, dataCw: 38 }, { count: 2, dataCw: 39 }], alignment: [6, 24, 42] },
  { version: 9, size: 53, dataCapacityBytes: 180, ecPerBlock: 22, blocks: [{ count: 3, dataCw: 36 }, { count: 2, dataCw: 37 }], alignment: [6, 26, 46] },
  { version: 10, size: 57, dataCapacityBytes: 213, ecPerBlock: 26, blocks: [{ count: 4, dataCw: 43 }, { count: 1, dataCw: 44 }], alignment: [6, 28, 50] },
  { version: 11, size: 61, dataCapacityBytes: 251, ecPerBlock: 30, blocks: [{ count: 1, dataCw: 50 }, { count: 4, dataCw: 51 }], alignment: [6, 30, 54] },
  { version: 12, size: 65, dataCapacityBytes: 287, ecPerBlock: 22, blocks: [{ count: 6, dataCw: 36 }, { count: 2, dataCw: 37 }], alignment: [6, 32, 58] },
  { version: 13, size: 69, dataCapacityBytes: 331, ecPerBlock: 22, blocks: [{ count: 8, dataCw: 37 }, { count: 1, dataCw: 38 }], alignment: [6, 34, 62] },
  { version: 14, size: 73, dataCapacityBytes: 362, ecPerBlock: 24, blocks: [{ count: 4, dataCw: 40 }, { count: 5, dataCw: 41 }], alignment: [6, 26, 46, 66] },
  { version: 15, size: 77, dataCapacityBytes: 412, ecPerBlock: 24, blocks: [{ count: 5, dataCw: 41 }, { count: 5, dataCw: 42 }], alignment: [6, 26, 48, 70] },
];

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]!;
      next[j + 1] ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function appendBits(out: number[], value: number, bitCount: number): void {
  for (let i = bitCount - 1; i >= 0; i--) {
    out.push((value >>> i) & 1);
  }
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalDataCw = spec.blocks.reduce((sum, b) => sum + b.count * b.dataCw, 0);
  const bits: number[] = [];

  // Mode indicator: 0100 (Byte mode)
  appendBits(bits, 0b0100, 4);
  // Character count indicator: 8 bits for versions 1–9, 16 bits for version 10+
  appendBits(bits, bytes.length, spec.version >= 10 ? 16 : 8);
  for (const b of bytes) {
    appendBits(bits, b, 8);
  }

  const maxBits = totalDataCw * 8;
  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, maxBits - bits.length);
  appendBits(bits, 0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const cw = new Uint8Array(totalDataCw);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]!;
    cw[idx++] = v;
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (idx < totalDataCw) {
    cw[idx++] = padBytes[padIdx % 2]!;
    padIdx++;
  }

  return cw;
}

function interleaveBlocks(dataCw: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (const group of spec.blocks) {
    for (let i = 0; i < group.count; i++) {
      const slice = dataCw.slice(offset, offset + group.dataCw);
      offset += group.dataCw;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
    }
  }

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  const totalLen =
    dataCw.length + ecBlocks.length * spec.ecPerBlock;
  const out = new Uint8Array(totalLen);
  let pos = 0;

  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out[pos++] = block[i]!;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      out[pos++] = ec[i]!;
    }
  }
  return out;
}

function computeFormatBits(mask: number): number {
  // EC Level M = 00
  const data = (0b00 << 3) | (mask & 0b111);
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
}

function maskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return false;
  }
}

function buildMatrix(spec: VersionSpec, codewords: Uint8Array): boolean[][] {
  const n = spec.size;
  const isFunction = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const modules = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    isFunction[r]![c] = true;
    modules[r]![c] = dark;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (isBorder || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns. Only the three that overlap finder patterns are omitted;
  // those centered on the timing patterns (versions 7+) must still be drawn.
  const centers = spec.alignment;
  const first = centers[0];
  const last = centers[centers.length - 1];
  for (const rCenter of centers) {
    for (const cCenter of centers) {
      const overlapsFinder =
        (rCenter === first && (cCenter === first || cCenter === last)) ||
        (rCenter === last && cCenter === first);
      if (overlapsFinder) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(rCenter + dr, cCenter + dc, dist === 0 || dist === 2);
        }
      }
    }
  }

  // Reserve format information areas + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = n - 8; i < n; i++) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  setFn(n - 8, 8, true); // Dark module

  // Version info for versions >= 7
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((vBits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = (i % 3) + n - 11;
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  // Place data bits in upward/downward zigzag
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunction[r]![c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3]!;
          dark = Boolean((byte >>> (7 - (bitIndex & 7))) & 1);
          bitIndex++;
        }
        modules[r]![c] = dark;
      }
    }
    upward = !upward;
  }

  // Try all 8 masks and select the lowest penalty score
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestGrid: boolean[][] = modules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (isFunction[r]![c] ? val : val !== maskBit(mask, r, c))),
    );
    applyFormatBits(candidate, mask);
    const penalty = evaluatePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestGrid = candidate;
    }
  }
  void bestMask;
  return bestGrid;
}

function applyFormatBits(grid: boolean[][], mask: number): void {
  const n = grid.length;
  const bits = computeFormatBits(mask);
  const bit = (i: number) => Boolean((bits >>> i) & 1);

  // Around top-left finder
  for (let i = 0; i <= 5; i++) grid[8]![i] = bit(14 - i);
  grid[8]![7] = bit(8);
  grid[8]![8] = bit(7);
  grid[7]![8] = bit(6);
  for (let i = 0; i <= 5; i++) grid[5 - i]![8] = bit(5 - i);

  // Top-right and bottom-left
  for (let i = 0; i < 8; i++) grid[8]![n - 1 - i] = bit(i);
  for (let i = 0; i < 7; i++) grid[n - 1 - i]![8] = bit(14 - i);
}

function evaluatePenalty(grid: boolean[][]): number {
  const n = grid.length;
  let penalty = 0;

  // Rule 1: runs of 5+ identical modules in rows/cols
  for (let r = 0; r < n; r++) {
    let runLen = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r]![c] === grid[r]![c - 1]) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let runLen = 1;
    for (let r = 1; r < n; r++) {
      if (grid[r]![c] === grid[r - 1]![c]) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r]![c];
      if (v === grid[r]![c + 1] && v === grid[r + 1]![c] && v === grid[r + 1]![c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark/light balance
  let darkCount = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r]![c]) darkCount++;
    }
  }
  const percent = (darkCount * 100) / (n * n);
  penalty += Math.floor(Math.abs(percent - 50) / 5) * 10;

  return penalty;
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSION_SPECS_M.find((s) => bytes.length <= s.dataCapacityBytes);
  if (!spec) {
    throw new Error(`QR payload too long (${bytes.length} bytes; max 412)`);
  }
  const dataCw = encodeDataCodewords(bytes, spec);
  const interleaved = interleaveBlocks(dataCw, spec);
  return buildMatrix(spec, interleaved);
}

/** Render a crisp, quiet-zone-padded inline SVG QR code. */
export function renderQrSvg(text: string, opts?: { quietZone?: number }): string {
  const matrix = generateQrMatrix(text);
  const quiet = opts?.quietZone ?? 4;
  const n = matrix.length;
  const total = n + quiet * 2;
  const parts: string[] = [];

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r]![c]) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="Authenticator QR code" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${parts.join("")}" fill="#1c1917"/></svg>`;
}
