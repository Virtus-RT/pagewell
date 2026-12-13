import { describe, expect, it } from "vitest";
import {
  FALLBACK_DEFAULT_DELAYS,
  fallbackPhoneStartSchema,
  fallbackPhoneVerifySchema,
  oncallFallbackUpdateSchema,
} from "./index";

describe("fallback contracts", () => {
  it("normalizes a typed number to E.164 and refuses anything else", () => {
    expect(fallbackPhoneStartSchema.parse({ number: " +1 (415) 555-0123 " }).number).toBe(
      "+14155550123",
    );
    for (const number of ["4155550123", "+0155550123", "+1415", "+14155550123456789", "call me"]) {
      expect(fallbackPhoneStartSchema.safeParse({ number }).success).toBe(false);
    }
  });

  it("takes a 6 digit code only", () => {
    expect(fallbackPhoneVerifySchema.safeParse({ code: "012345" }).success).toBe(true);
    expect(fallbackPhoneVerifySchema.safeParse({ code: "12345" }).success).toBe(false);
    expect(fallbackPhoneVerifySchema.safeParse({ code: "12a456" }).success).toBe(false);
  });

  it("limits delays to 1 to 60 minutes or off, and defaults to 2, 5 and 10", () => {
    expect(oncallFallbackUpdateSchema.safeParse({ sms: null }).success).toBe(true);
    expect(oncallFallbackUpdateSchema.safeParse({ email: 0 }).success).toBe(false);
    expect(oncallFallbackUpdateSchema.safeParse({ email: 61 }).success).toBe(false);
    expect(oncallFallbackUpdateSchema.safeParse({}).success).toBe(false);
    expect(oncallFallbackUpdateSchema.safeParse({ email: 1, other: 1 }).success).toBe(false);
    expect(FALLBACK_DEFAULT_DELAYS).toEqual({ email: 2, sms: 5, voice: 10 });
  });
});
