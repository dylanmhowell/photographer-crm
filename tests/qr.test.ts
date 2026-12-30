import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { buildOtpAuthUri, generateTotpSecret } from "../src/lib/mfa";
import { generateQrMatrix } from "../src/lib/qr";

// Byte-mode capacity at error correction level M for QR versions 1–15.
const CAPACITIES = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412];
const ALIGNMENT_CENTERS: Record<number, number[]> = {
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
  15: [6, 26, 48, 70],
};

function payload(length: number): string {
  return Array.from({ length }, (_, i) => String.fromCharCode(97 + ((i * 7) % 26))).join("");
}

describe("QR encoder", () => {
  it("draws every alignment pattern, including those on the timing patterns", () => {
    for (const [version, centers] of Object.entries(ALIGNMENT_CENTERS)) {
      const matrix = generateQrMatrix(payload(CAPACITIES[Number(version) - 1]!));
      const first = centers[0];
      const last = centers[centers.length - 1];
      for (const row of centers) {
        for (const col of centers) {
          if ((row === first && (col === first || col === last)) || (row === last && col === first)) {
            continue;
          }
          for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
              const expected = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
              assert.equal(
                matrix[row + dr]![col + dc],
                expected,
                `version ${version}: bad alignment pattern at (${row}, ${col})`,
              );
            }
          }
        }
      }
    }
  });

  it("matches reference-verified output for every supported version", () => {
    // Each matrix hashed here was checked module-for-module against the `qrcode`
    // npm package. Re-verify with an independent encoder or decoder before updating.
    const hash = createHash("sha256");
    CAPACITIES.forEach((capacity, i) => {
      const matrix = generateQrMatrix(payload(capacity));
      assert.equal(matrix.length, 21 + i * 4);
      hash.update(matrix.map((row) => row.map((dark) => (dark ? "1" : "0")).join("")).join("\n"));
    });
    assert.equal(hash.digest("hex"), "d6c31e919cf9e4b9c541c94ecbd35961d6faf57abddd7b8140cffc64bdb3a486");
  });

  it("rejects payloads beyond the supported capacity", () => {
    assert.throws(() => generateQrMatrix(payload(413)), /too long/);
  });
});

describe("otpauth URI", () => {
  const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

  it("follows the Key URI Format for spaces and colons", () => {
    const uri = buildOtpAuthUri({
      issuer: "Studio: North & Co",
      accountName: "owner@example.com",
      secret,
    });
    assert.equal(
      uri,
      `otpauth://totp/Studio%20North%20%26%20Co:owner%40example.com?secret=${secret}` +
        "&issuer=Studio%20North%20%26%20Co&algorithm=SHA1&digits=6&period=30",
    );
  });

  it("always fits in a QR code, even with very long or non-ASCII names", () => {
    for (const unit of ["a", "é", "写", "📷"]) {
      const uri = buildOtpAuthUri({
        issuer: unit.repeat(200),
        accountName: unit.repeat(300),
        secret: generateTotpSecret(),
      });
      assert.doesNotThrow(() => generateQrMatrix(uri));
    }
  });
});
