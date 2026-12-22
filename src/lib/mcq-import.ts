import * as XLSX from "xlsx";

export const MCQ_HEADERS = [
  "Question",
  "Option A",
  "Option B",
  "Option C",
  "Option D",
  "Correct Answer",
  "Difficulty",
  "Topic",
] as const;

export type ImportedQuestion = {
  question: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  correct_answer: "A" | "B" | "C" | "D";
  difficulty: "Easy" | "Medium" | "Hard";
  topic: string;
};

export type ImportPreview = {
  questions: ImportedQuestion[];
  errors: string[];
};

const fieldLimits = [4000, 1000, 1000, 1000, 1000, 1, 6, 160] as const;
const requiredColumns = [0, 1, 2, 3, 4, 5, 6] as const;

function cellText(value: unknown): string {
  return value == null ? "" : String(value).trim();
}

export function parseMcqWorkbook(buffer: ArrayBuffer): ImportPreview {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: "array", cellFormula: false });
  } catch {
    return { questions: [], errors: ["The selected file is not a readable Excel workbook."] };
  }

  if (workbook.SheetNames.length !== 1 || workbook.SheetNames[0] !== "MCQs") {
    return {
      questions: [],
      errors: ['The workbook must contain only one worksheet named "MCQs".'],
    };
  }

  const sheet = workbook.Sheets["MCQs"];
  if (!sheet) {
    return { questions: [], errors: ['The workbook is missing the "MCQs" worksheet.'] };
  }

  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: false,
    defval: "",
    blankrows: true,
  });
  const errors: string[] = [];
  const header = rows[0] ?? [];
  if (
    header.length !== MCQ_HEADERS.length ||
    MCQ_HEADERS.some((value, index) => header[index] !== value)
  ) {
    errors.push(`Row 1 must contain exactly these headers, in order: ${MCQ_HEADERS.join(", ")}.`);
    return { questions: [], errors };
  }

  const dataRows = rows
    .slice(1)
    .map((cells, index) => ({ cells, rowNumber: index + 2 }))
    .filter(({ cells }) => cells.some((value) => cellText(value) !== ""));
  if (dataRows.length !== 50) {
    errors.push(
      `The MCQs worksheet has ${dataRows.length} non-empty question rows; exactly 50 are required.`,
    );
  }

  const questions: ImportedQuestion[] = [];
  for (const { cells, rowNumber } of dataRows) {
    if (
      cells.length > MCQ_HEADERS.length &&
      cells.slice(MCQ_HEADERS.length).some((value) => cellText(value) !== "")
    ) {
      errors.push(`Row ${rowNumber}: unexpected data after the Topic column.`);
    }

    const values = MCQ_HEADERS.map((_, index) => cellText(cells[index]));
    let valid = true;
    for (const index of requiredColumns) {
      if (!values[index]) {
        errors.push(`Row ${rowNumber}: ${MCQ_HEADERS[index] ?? "This field"} is required.`);
        valid = false;
      }
    }

    values.forEach((value, index) => {
      if (value.length > (fieldLimits[index] ?? Number.POSITIVE_INFINITY)) {
        errors.push(
          `Row ${rowNumber}: ${MCQ_HEADERS[index] ?? "This field"} exceeds ${fieldLimits[index]} characters.`,
        );
        valid = false;
      }
    });

    if (!["A", "B", "C", "D"].includes(values[5] ?? "")) {
      errors.push(`Row ${rowNumber}: Correct Answer must be A, B, C, or D.`);
      valid = false;
    }
    if (!["Easy", "Medium", "Hard"].includes(values[6] ?? "")) {
      errors.push(`Row ${rowNumber}: Difficulty must be Easy, Medium, or Hard.`);
      valid = false;
    }
    if (!valid) continue;

    questions.push({
      question: values[0] ?? "",
      option_a: values[1] ?? "",
      option_b: values[2] ?? "",
      option_c: values[3] ?? "",
      option_d: values[4] ?? "",
      correct_answer: values[5] as ImportedQuestion["correct_answer"],
      difficulty: values[6] as ImportedQuestion["difficulty"],
      topic: values[7] ?? "",
    });
  }

  return { questions, errors };
}

export function downloadMcqTemplate(): void {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[...MCQ_HEADERS]]);
  sheet["!cols"] = MCQ_HEADERS.map((header) => ({ wch: Math.max(header.length + 2, 18) }));
  XLSX.utils.book_append_sheet(workbook, sheet, "MCQs");
  XLSX.writeFile(workbook, "pdc-mcq-template.xlsx");
}
