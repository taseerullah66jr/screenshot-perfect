import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import { MCQ_HEADERS, parseMcqWorkbook } from "@/lib/mcq-import";

function workbookBuffer(rows: unknown[][], sheetName = "MCQs"): ArrayBuffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), sheetName);
  return XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

function questionRow(index: number): string[] {
  return [
    `Question ${index}`,
    "Choice A",
    "Choice B",
    "Choice C",
    "Choice D",
    "B",
    "Medium",
    "General",
  ];
}

describe("MCQ workbook import", () => {
  it("accepts exactly 50 complete questions from the exact MCQs worksheet", () => {
    const preview = parseMcqWorkbook(
      workbookBuffer([
        [...MCQ_HEADERS],
        ...Array.from({ length: 50 }, (_, index) => questionRow(index + 1)),
      ]),
    );

    expect(preview.errors).toEqual([]);
    expect(preview.questions).toHaveLength(50);
    expect(preview.questions[0]?.correct_answer).toBe("B");
  });

  it("rejects a workbook with fewer than 50 question rows", () => {
    const preview = parseMcqWorkbook(
      workbookBuffer([
        [...MCQ_HEADERS],
        ...Array.from({ length: 49 }, (_, index) => questionRow(index + 1)),
      ]),
    );

    expect(preview.errors).toContain(
      "The MCQs worksheet has 49 non-empty question rows; exactly 50 are required.",
    );
  });

  it("reports row-specific missing fields and invalid answer keys", () => {
    const invalid = questionRow(1);
    invalid[1] = "";
    invalid[5] = "E";
    const preview = parseMcqWorkbook(
      workbookBuffer([
        [...MCQ_HEADERS],
        invalid,
        ...Array.from({ length: 49 }, (_, index) => questionRow(index + 2)),
      ]),
    );

    expect(preview.errors).toContain("Row 2: Option A is required.");
    expect(preview.errors).toContain("Row 2: Correct Answer must be A, B, C, or D.");
  });

  it("rejects alternate worksheet names and header spellings", () => {
    const wrongSheet = parseMcqWorkbook(workbookBuffer([[...MCQ_HEADERS]], "Questions"));
    const wrongHeaders: string[] = [...MCQ_HEADERS];
    wrongHeaders[0] = "question";
    const wrongHeader = parseMcqWorkbook(workbookBuffer([wrongHeaders]));

    expect(wrongSheet.errors[0]).toContain('only one worksheet named "MCQs"');
    expect(wrongHeader.errors[0]).toContain("Row 1 must contain exactly these headers");
  });
});
