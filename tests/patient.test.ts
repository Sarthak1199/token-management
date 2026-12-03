import { describe, expect, it } from "vitest";
import { ageSchema, nameSchema, generatePatientCode, genderSchema, normalisePhone } from "@/lib/domain/patient";

describe("phone", () => {
  it.each([
    ["9811728073", "+919811728073"],
    ["98117 28073", "+919811728073"],
    ["+91 98117 28073", "+919811728073"],
    ["919811728073", "+919811728073"],
    ["09811728073", "+919811728073"],
    ["+91-98117-28073", "+919811728073"],
  ])("normalises %s", (input, out) => expect(normalisePhone(input)).toBe(out));

  it.each(["", "12345", "5811728073", "981172807", "98117280734", "abcdefghij", "+1 415 555 0100"])("rejects %s", (input) =>
    expect(normalisePhone(input)).toBeNull(),
  );
});

describe("age and gender", () => {
  it("accepts 0 to 120", () => {
    expect(ageSchema.safeParse("0").success).toBe(true);
    expect(ageSchema.safeParse(120).success).toBe(true);
  });
  it("rejects out of range and junk", () => {
    for (const v of [-1, 121, "abc", 3.5, ""]) expect(ageSchema.safeParse(v).success).toBe(false);
  });
  it("accepts the four genders only", () => {
    for (const g of ["Female", "Male", "Other", "Prefer not to say"]) expect(genderSchema.safeParse(g).success).toBe(true);
    expect(genderSchema.safeParse("x").success).toBe(false);
  });
});

describe("names", () => {
  it("accepts ordinary names, including accents and other scripts", () => {
    for (const n of ["Asha Verma", "José Álvarez", "प्रिया शर्मा", "O'Brien-Smith Jr."]) expect(nameSchema.safeParse(n).success, n).toBe(true);
  });
  it("refuses control characters such as a null byte, tabs and line breaks", () => {
    for (const n of ["a\u0000b", "Asha\nVerma", "Asha\tVerma", "\u0007bell", "x\u007fy"]) expect(nameSchema.safeParse(n).success, JSON.stringify(n)).toBe(false);
  });
});

describe("patient code", () => {
  it("has the LG- format", () => expect(generatePatientCode(() => false)).toMatch(/^LG-\d{5}$/));
  it("is unique even when random collides", () => {
    const used = new Set<string>();
    let calls = 0;
    const rand = () => (calls++ < 3 ? 0.5 : Math.random());
    const a = generatePatientCode((c) => used.has(c), rand);
    used.add(a);
    const b = generatePatientCode((c) => used.has(c), rand);
    expect(a).not.toBe(b);
  });
});
