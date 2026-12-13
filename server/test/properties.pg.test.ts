import { describe, expect, it } from "vitest";
import { AMENITIES, amenityTypes, propertyTypeDef } from "../src/properties/catalog";
import { fieldsSchema, isVisible, mergeAttributes, missingRequired } from "../src/properties/fields";
import { pricingSchema } from "../src/properties/schemas";

const pg = propertyTypeDef("PG")!;
const hostel = propertyTypeDef("HOSTEL")!;

describe("PG / hostel building fields", () => {
  it("have the PG fields and no flat fields", () => {
    for (const t of [pg, hostel]) {
      const keys = t.buildingFields.map((f) => f.key);
      for (const k of ["pgFor", "foodProvided", "mealsIncluded", "foodType", "foodChargesIncluded", "foodChargesMonthly", "laundry", "housekeeping", "gateClosingTime", "wardenOnSite", "cctv", "minimumStayMonths"]) expect(keys).toContain(k);
      for (const flat of ["bhkType", "carpetArea", "builtUpArea", "bedrooms", "floorNumber", "pgType", "foodAvailable"]) expect(keys).not.toContain(flat);
      expect(t.unitFields).toHaveLength(0);
      expect(t.buildingFields.find((f) => f.key === "pgFor")).toMatchObject({ type: "select", required: true, options: ["BOYS", "GIRLS", "CO_LIVING"] });
    }
  });
  it("validates types: multiselect meals, money, minimum stay 0 to 24", () => {
    const s = fieldsSchema(pg.buildingFields);
    expect(s.parse({ mealsIncluded: ["DINNER", "BREAKFAST", "DINNER"] }).mealsIncluded).toEqual(["BREAKFAST", "DINNER"]);
    expect(() => s.parse({ mealsIncluded: ["SNACKS"] })).toThrow();
    expect(s.parse({ foodChargesMonthly: 3500 }).foodChargesMonthly).toBe("3500.00");
    expect(() => s.parse({ minimumStayMonths: 25 })).toThrow();
    expect(() => s.parse({ housekeeping: "HOURLY" })).toThrow();
    expect(() => s.parse({ bhkType: "2BHK" })).toThrow(); // flat field rejected
  });
  it("food details show only when food is provided; food charges only when not included", () => {
    const meals = pg.buildingFields.find((f) => f.key === "mealsIncluded")!;
    const charges = pg.buildingFields.find((f) => f.key === "foodChargesMonthly")!;
    expect(isVisible(meals, { foodProvided: "YES" })).toBe(true);
    expect(isVisible(meals, { foodProvided: "NO" })).toBe(false);
    expect(isVisible(charges, { foodChargesIncluded: "NO" })).toBe(true);
    expect(isVisible(charges, { foodChargesIncluded: "YES" })).toBe(false);
    expect(missingRequired(pg.buildingFields, { name: "Sri PG", totalFloors: 3, totalUnits: 10 })).toEqual(["PG for"]);
  });
  it("an empty meal list removes the stored value", () => {
    expect(mergeAttributes({ mealsIncluded: ["LUNCH"], pgFor: "BOYS" }, { mealsIncluded: [] })).toEqual({ pgFor: "BOYS" });
  });
});

describe("pricing benefits", () => {
  it("up to 10, trimmed, 1 to 100 characters, no duplicates; [] clears", () => {
    expect(pricingSchema.parse({ benefits: ["  No brokerage ", "Free Wi-Fi"] }).benefits).toEqual(["No brokerage", "Free Wi-Fi"]);
    expect(pricingSchema.parse({ benefits: [] }).benefits).toEqual([]);
    expect(pricingSchema.safeParse({ benefits: Array.from({ length: 11 }, (_, i) => `B${i}`) }).success).toBe(false);
    expect(pricingSchema.safeParse({ benefits: ["   "] }).success).toBe(false);
    expect(pricingSchema.safeParse({ benefits: ["x".repeat(101)] }).success).toBe(false);
    expect(pricingSchema.safeParse({ benefits: ["Free Wi-Fi", "free wi-fi"] }).success).toBe(false);
  });
  it("advance rent is optional (not asked, older apps may still send it)", () => {
    expect(pricingSchema.safeParse({ monthlyRent: 15000 }).success).toBe(true);
    expect(pricingSchema.safeParse({ advanceRentMonths: 2 }).success).toBe(true);
  });
});

describe("amenity scopes", () => {
  it("every amenity has a scope", () => {
    for (const a of AMENITIES) expect(["BUILDING", "UNIT", "PG_ROOM"]).toContain(a.scope);
  });
  it("PG items only for PG / hostel; PG doesn't get the duplicate generic items", () => {
    const pgItems = ["PG_MEALS", "PG_LAUNDRY", "PG_HOUSEKEEPING", "PG_HOT_WATER", "PG_WIFI", "PG_POWER_BACKUP", "PG_STUDY_TABLE", "PG_CUPBOARD", "PG_COMMON_TV"];
    for (const k of pgItems) expect(amenityTypes(AMENITIES.find((a) => a.key === k)!)).toEqual(["PG", "HOSTEL"]);
    expect(AMENITIES.find((a) => a.key === "PG_CUPBOARD")!.scope).toBe("PG_ROOM");
    expect(amenityTypes(AMENITIES.find((a) => a.key === "HOUSEKEEPING")!)).not.toContain("PG");
    expect(amenityTypes(AMENITIES.find((a) => a.key === "LIFT")!)).toContain("PG");
  });
});
