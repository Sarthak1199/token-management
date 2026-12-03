import { describe, expect, it } from "vitest";
import { summarizePatients, summarizeVisits } from "@/lib/analytics";
import { csvCell, toCsv } from "@/lib/csv";
import type { PatientRow, VisitRow } from "@/lib/server/records";

const MIN = 60_000;
const T0 = Date.parse("2026-12-02T11:00:00+05:30");
const visit = (o: Partial<VisitRow>): VisitRow => ({
  tokenId: Math.random().toString(), visitDate: "2026-12-02", slot: 0, tokenNo: 1, name: "A B", phone: "+91 98765 43210", patientCode: "LG-00001",
  age: 30, gender: "Female", marketingConsent: false, visitType: "Consult", status: "done", issuedAt: T0, calledAt: T0 + 10 * MIN, completedAt: T0 + 20 * MIN, returning: false, ...o,
});

describe("summarizeVisits", () => {
  it("counts states, people, waits and consultation time", () => {
    const s = summarizeVisits([
      visit({ patientCode: "A" }),
      visit({ patientCode: "A", visitDate: "2026-12-03", returning: true, calledAt: T0 + 20 * MIN, completedAt: T0 + 50 * MIN }),
      visit({ patientCode: "B", status: "skipped", calledAt: null, completedAt: T0 + 5 * MIN, gender: null, visitType: "Procedure" }),
      visit({ patientCode: "C", status: "waiting", calledAt: null, completedAt: null, returning: true }),
    ]);
    expect(s).toMatchObject({ total: 4, consulted: 2, skipped: 1, inQueue: 1, patients: 3, newPatients: 2, returningPatients: 1 });
    expect(s.avgWaitMin).toBe(15); // (10 + 20) / 2 of those who were called
    expect(s.avgConsultMin).toBe(20); // (10 + 30) / 2
    expect(s.byVisitType).toEqual({ Consult: 3, Procedure: 1 });
    expect(s.byGender["Not given"]).toBe(1);
    expect(s.perDay).toEqual([{ date: "2026-12-02", count: 3 }, { date: "2026-12-03", count: 1 }]);
    expect(s.busiestHour).toEqual({ hour: 11, count: 4 });
  });

  it("is empty-safe", () => {
    expect(summarizeVisits([])).toMatchObject({ total: 0, avgWaitMin: null, avgConsultMin: null, busiestHour: null, perDay: [] });
  });
});

describe("summarizePatients", () => {
  const p = (o: Partial<PatientRow>): PatientRow => ({ patientId: "x", patientCode: "LG-1", name: "A B", phone: "", age: 40, gender: "Male", registeredAt: T0, marketingConsent: false, visits: 1, lastVisitDate: null, ...o });
  it("summarises", () => {
    const s = summarizePatients([p({ visits: 0 }), p({ visits: 3, marketingConsent: true, age: 20, gender: null }), p({ age: null })]);
    expect(s).toMatchObject({ total: 3, withMarketingConsent: 1, returning: 1, neverVisited: 1, avgAge: 30 });
    expect(s.byGender).toEqual({ Male: 2, "Not given": 1 });
  });
});

describe("csv", () => {
  it("quotes cells that need it", () => {
    expect(csvCell('He said "hi", ok')).toBe('"He said ""hi"", ok"');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(7)).toBe("7");
  });
  it("defuses spreadsheet formulas but keeps phone numbers and negatives", () => {
    for (const bad of ["=HYPERLINK(\"http://x\")", "@SUM(A1)", "+cmd|' /C calc'!A0", "-2+3+cmd", "\tTAB", "=1+1"]) expect(csvCell(bad).replace(/^"/, "")).toMatch(/^'/);
    expect(csvCell("+91 98765 43210")).toBe("+91 98765 43210");
    expect(csvCell("-5")).toBe("-5");
  });
  it("builds a file with a BOM and CRLF rows", () => {
    expect(toCsv(["a", "b"], [[1, "x,y"]])).toBe('﻿a,b\r\n1,"x,y"\r\n');
  });
});
