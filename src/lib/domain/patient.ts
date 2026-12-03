import { z } from "zod";
import { GENDERS, type Gender } from "./types";

/** Normalise an Indian mobile to +91XXXXXXXXXX, or null if it is not valid. */
export function normalisePhone(input: string): string | null {
  let digits = input.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

/** +919811728073 -> +91 98117 28073 (display) */
export function displayPhone(e164: string): string {
  const d = e164.replace(/^\+91/, "");
  return `+91 ${d.slice(0, 5)} ${d.slice(5)}`;
}

export const nameSchema = z
  .string({ message: "Please enter your full name" })
  .trim()
  .min(2, "Please enter your full name")
  .max(80, "That name is too long")
  // Hidden control characters (such as a null byte) are never part of a name, and the database refuses them.
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "Please use letters only in your name");
// An empty field must not become 0, so blank strings are treated as missing.
const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
export const ageSchema = z.preprocess(blankToUndefined, z.coerce.number({ message: "Please enter your age" }).int("Age must be a whole number").min(0, "Age must be 0 to 120").max(120, "Age must be 0 to 120"));
export const genderSchema = z.enum(GENDERS as [Gender, ...Gender[]], { message: "Please choose one" });

const CODE_DIGITS = 5;

/** LG-12345. Random, not derived from the phone number. */
export function generatePatientCode(exists: (code: string) => boolean, rand: () => number = Math.random): string {
  for (let i = 0; i < 1000; i++) {
    const n = Math.floor(rand() * 10 ** CODE_DIGITS);
    const code = `LG-${String(n).padStart(CODE_DIGITS, "0")}`;
    if (!exists(code)) return code;
  }
  throw new Error("Could not generate a unique patient code");
}
