import { describe, expect, it } from "vitest";

import {
  buildFingerprintQuery,
  extractProductFingerprint,
  fingerprintGroupKeyForTarget,
  matchProductFingerprint,
} from "@/lib/search/product-fingerprint";

describe("extractProductFingerprint", () => {
  it("extracts appliance brand, model, core type and capacity", () => {
    const fingerprint = extractProductFingerprint(
      "LG F4V5RYP2T 8kg Front Load Washing Machine",
    );
    expect(fingerprint.brand).toBe("lg");
    expect(fingerprint.model).toBeTruthy();
    expect(fingerprint.coreType).toBe("washing-machine");
    expect(fingerprint.specs).toContainEqual({ kind: "weight", value: "8kg" });
  });

  it("extracts phone storage without confusing RAM", () => {
    const fingerprint = extractProductFingerprint(
      "Samsung Galaxy S24 Ultra 12GB RAM 256GB Storage",
    );
    expect(fingerprint.brand).toBe("samsung");
    expect(fingerprint.coreType).toBe("phone");
    expect(fingerprint.keySpec).toBe("256gb");
  });

  it("recognises Arabic appliance words and brands", () => {
    const fingerprint = extractProductFingerprint("غسالة صحون بوش 12 فرد");
    expect(fingerprint.brand).toBe("bosch");
    expect(fingerprint.coreType).toBe("dishwasher");
  });

  it("extracts TV size and air-conditioner cooling capacity", () => {
    expect(extractProductFingerprint("Samsung 55 inch Smart TV").keySpec).toBe(
      "55 inch",
    );
    expect(extractProductFingerprint("Carrier 1.5 ton Split AC").keySpec).toBe(
      "1.5 ton",
    );
  });
});

describe("matchProductFingerprint", () => {
  it("tiers identical model numbers as an exact match", () => {
    const target = extractProductFingerprint("Apple iPhone 15 Pro 128GB");
    const candidate = extractProductFingerprint("Apple iPhone 15 Pro 128GB");
    expect(matchProductFingerprint(target, candidate)).toMatchObject({
      tier: 1,
      conflict: false,
    });
  });

  it("rejects conflicting storage on the same model", () => {
    const target = extractProductFingerprint("Samsung Galaxy S24 Ultra 256GB");
    const candidate = extractProductFingerprint("Samsung Galaxy S24 Ultra 512GB");
    expect(matchProductFingerprint(target, candidate).conflict).toBe(true);
  });

  it("rejects different brands even when the core type matches", () => {
    const target = extractProductFingerprint("Samsung Galaxy Buds 2 Pro");
    const candidate = extractProductFingerprint("Apple AirPods Pro 2");
    expect(target.coreType).toBe("headphones");
    expect(matchProductFingerprint(target, candidate).conflict).toBe(true);
  });

  it("rejects accessories and parts", () => {
    const target = extractProductFingerprint("Apple iPhone 15");
    expect(
      matchProductFingerprint(
        target,
        extractProductFingerprint("Apple iPhone 15 Silicone Case"),
      ).conflict,
    ).toBe(true);
    expect(
      matchProductFingerprint(
        target,
        extractProductFingerprint("Apple iPhone 15 Battery Replacement"),
      ).conflict,
    ).toBe(true);
  });

  it("rejects mismatched washing-machine capacity", () => {
    const target = extractProductFingerprint("LG 8kg Washing Machine");
    const candidate = extractProductFingerprint("LG 9kg Washing Machine");
    expect(matchProductFingerprint(target, candidate).conflict).toBe(true);
  });

  it("treats 1.5 ton and 18000 BTU as equivalent", () => {
    const target = extractProductFingerprint("Carrier 1.5 ton Split AC");
    const candidate = extractProductFingerprint("Carrier 18000 BTU Split AC");
    expect(matchProductFingerprint(target, candidate)).toMatchObject({
      tier: 2,
      conflict: false,
    });
  });

  it("groups appliance variants under the target brand and type", () => {
    const target = extractProductFingerprint("LG 8kg Washing Machine");
    const candidate = extractProductFingerprint(
      "LG F4V5RYP2T 8kg Front Load Washing Machine",
    );
    expect(fingerprintGroupKeyForTarget(target, candidate)).toContain("washing-machine");
  });
});

describe("buildFingerprintQuery", () => {
  it("keeps the model and capacity but drops the generic device phrase", () => {
    const query = buildFingerprintQuery(
      "LG F4V5RYP2T 8kg Front Load Washing Machine",
    );
    expect(query).toContain("lg");
    expect(query).toContain("8kg");
    expect(query).not.toContain("washing machine");
  });
});
