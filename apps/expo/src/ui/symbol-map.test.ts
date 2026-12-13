import { describe, expect, it } from "vitest";
import { androidSymbolFor, SF_TO_MATERIAL } from "./symbol-map";

describe("SF Symbols on Android", () => {
  it("uses Material Symbols keys, never SF names", () => {
    for (const material of Object.values(SF_TO_MATERIAL)) {
      expect(material).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it("maps an SF name both ways and leaves unknown names unmapped", () => {
    expect(androidSymbolFor("bell")).toBe("notifications");
    expect(androidSymbolFor("bell.slash")).toBe("notifications_off");
    expect(androidSymbolFor("pagewell.does.not.exist")).toBeNull();
  });
});
