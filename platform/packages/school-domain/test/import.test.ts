import { describe, expect, it } from "vitest";
import { MAX_IMPORT_ROWS, parseCsv, planImport, type ImportContext } from "../src/index.ts";

const ctx = (o: Partial<ImportContext> = {}): ImportContext => ({ classes: new Map([["quran 1", "k1"]]), existing: [], ...o });

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, commas and newlines inside quotes, CRLF, a BOM, and blank lines", () => {
    const { rows, lines } = parseCsv('﻿Name,Note\r\n"Khan, Aisha","said ""hi"""\r\n\r\n"Multi\nline",x\r\nLast,y');
    expect(rows).toEqual([["Name", "Note"], ["Khan, Aisha", 'said "hi"'], ["Multi\nline", "x"], ["Last", "y"]]);
    expect(lines).toEqual([1, 2, 4, 6]);
  });
  it("detects semicolons and tabs (spreadsheet exports vary by locale), but not inside quoted headers", () => {
    expect(parseCsv("Name;Grade\nAisha;3").rows[1]).toEqual(["Aisha", "3"]);
    expect(parseCsv("Name\tGrade\nAisha\t3").rows[1]).toEqual(["Aisha", "3"]);
    expect(parseCsv('"Name, full";Grade\nA;3').rows[0]).toEqual(["Name, full", "Grade"]);
  });
  it("keeps a final record without a trailing newline, and an unterminated quote does not hang", () => {
    expect(parseCsv("a,b\nc,d").rows).toHaveLength(2);
    expect(parseCsv('a,b\n"c,d').rows).toEqual([["a", "b"], ["c,d"]]);
    expect(parseCsv("").rows).toEqual([]);
  });
});

describe("planImport", () => {
  it("reads flexible headers, guardians and classes into a plan", () => {
    const { plan, report } = planImport("Student Name,Grade,Date of Birth,Parent,Relationship,Phone,Email,Class\nAisha Khan,3,2016-04-02,Mona Khan,mother,+1 555 0100,Mona@X.test,Quran 1\nYusuf Ali,,,,,,,", ctx());
    expect(report).toMatchObject({ total: 2, toCreate: 2, errors: [], duplicates: [] });
    expect(plan[0]).toEqual({ line: 2, fullName: "Aisha Khan", grade: "3", dateOfBirth: "2016-04-02", guardian: { fullName: "Mona Khan", relationship: "mother", phone: "+1 555 0100", email: "mona@x.test" }, classId: "k1" });
    expect(plan[1]).toMatchObject({ fullName: "Yusuf Ali", guardian: null, classId: null, grade: null });
  });
  it("reports every problem with its file line, and plans only the valid rows", () => {
    const { plan, report } = planImport("Name,Date of Birth,Email,Class,Phone\n,2016-13-40,bad,Nope,x\nOK Child,2016-02-30,,,\nFine,2016-02-29,,,\n,,,,", ctx());
    expect(plan.map((p) => p.fullName)).toEqual(["Fine"]);   // the valid leap day is planned; the blank last row is skipped; rows 2 and 3 are rejected
    expect(report.errors.map((e) => `${e.line}:${e.message.split(" ")[0]}`)).toEqual(expect.arrayContaining(["2:name", "2:date", "2:guardian", "2:class", "3:date"]));
  });
  it("a guardian email without a guardian name is an error; guardian fields alone do not create a student", () => {
    const { report } = planImport("Name,Email\nKid,a@b.co", ctx());
    expect(report.errors).toEqual([{ line: 2, message: "guardian details need a guardian name" }]);
  });
  it("duplicates (same name and birth date, or name and grade without a birth date) are skipped, in the file and against existing students", () => {
    const csv = "Name,Grade,Date of Birth\nAisha Khan,3,2016-04-02\n aisha   KHAN ,4,2016-04-02\nAisha Khan,3,2015-01-01\nYusuf,4,\nyusuf,4,\nYusuf,5,\nExisting One,2,2014-05-05";
    const { plan, report } = planImport(csv, ctx({ existing: [{ fullName: "Existing One", dateOfBirth: "2014-05-05", grade: "2" }] }));
    expect(plan.map((p) => [p.fullName, p.grade, p.dateOfBirth])).toEqual([["Aisha Khan", "3", "2016-04-02"], ["Aisha Khan", "3", "2015-01-01"], ["Yusuf", "4", null], ["Yusuf", "5", null]]);
    expect(report.duplicates.map((d) => d.line)).toEqual([3, 6, 8]);
    expect(report.errors).toEqual([]);
  });
  it("ignores unknown columns but says so; needs a Name column; empty file; too many rows", () => {
    expect(planImport("Name,Favourite colour\nA,red", ctx()).report.ignoredColumns).toEqual(["Favourite colour"]);
    expect(planImport("Grade\n3", ctx()).report.errors[0]!.message).toMatch(/"Name" column/);
    expect(planImport("", ctx()).report.errors[0]!.message).toMatch(/empty/);
    const big = "Name\n" + Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `Kid ${i}`).join("\n");
    expect(planImport(big, ctx()).report.errors[0]!.message).toMatch(/too many rows/);
    expect(planImport("Name\n" + Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `Kid ${i}`).join("\n"), ctx()).report.toCreate).toBe(MAX_IMPORT_ROWS);
  });
  it("length limits mirror the database, and class names match case-insensitively", () => {
    const { report } = planImport(`Name,Grade,Class\n${"x".repeat(201)},${"g".repeat(51)},QURAN 1`, ctx());
    expect(report.errors.map((e) => e.message)).toEqual(["name is longer than 200 characters", "grade is longer than 50 characters"]);
    expect(planImport("Name,Class\nA,QURAN 1", ctx()).plan[0]!.classId).toBe("k1");
  });
  it("hostile cells are kept as plain text (nothing is evaluated), spreadsheet formulas are only neutralised on export", () => {
    const { plan } = planImport('Name\n"=HYPERLINK(""http://evil"")"', ctx());
    expect(plan[0]!.fullName).toBe('=HYPERLINK("http://evil")');
  });
});
