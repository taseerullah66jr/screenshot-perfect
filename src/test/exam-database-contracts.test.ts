import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const foundationSql = readFileSync("drizzle/migrations/0000_pdc_exam_foundation.sql", "utf8");

describe("exam database migration contracts", () => {
  it("locks confirmed answers against update and delete", () => {
    expect(foundationSql).toMatch(
      /create trigger immutable_confirmed_answers before update or delete on public\.attempt_answers/i,
    );
    expect(foundationSql).toMatch(
      /raise exception 'Confirmed answers cannot be changed or deleted'/i,
    );
  });

  it("checks deadlines before locking answers or skipping a question", () => {
    expect(foundationSql.match(/v_attempt\.expires_at <= now\(\)/gi)).toHaveLength(4);
    expect(foundationSql).toMatch(
      /perform public\.finalize_attempt_internal\(p_attempt_id, v_attempt\.expires_at <= now\(\)\)/i,
    );
  });

  it("grades only confirmed answers and checks the configured passing mark", () => {
    expect(foundationSql).toMatch(
      /join public\.questions q on q\.id=aa\.question_id where aa\.attempt_id=p_attempt_id and aa\.selected_option=q\.correct_answer/i,
    );
    expect(foundationSql).toMatch(/passed=\(v_marks >= v_passing\)/i);
  });

  it("enforces the configured reattempt rule when starting a published test", () => {
    expect(foundationSql).toMatch(
      /if not v_test\.allow_reattempts then[\s\S]*from public\.attempts where student_id=v_uid and test_id=p_test_id/i,
    );
  });
});
