import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  getAttemptQuestion,
  submitAttempt,
  confirmAnswer,
  skipQuestion,
} from "@/lib/pdc.functions";

export const Route = createFileRoute("/exam/$attemptId")({
  component: ExamPage,
});

type ExamQuestion = {
  status: string;
  expires_at: string;
  current_question_index: number;
  answered_count: number;
  total_questions: number;
  question_id?: string;
  question?: string;
  options?: Record<string, string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseQuestion(value: unknown): ExamQuestion {
  if (
    !isRecord(value) ||
    typeof value["status"] !== "string" ||
    typeof value["expires_at"] !== "string"
  ) {
    throw new Error("The exam server returned an invalid question.");
  }
  const options = isRecord(value["options"])
    ? Object.fromEntries(
        Object.entries(value["options"]).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      )
    : undefined;
  const questionId = typeof value["question_id"] === "string" ? value["question_id"] : undefined;
  const questionText = typeof value["question"] === "string" ? value["question"] : undefined;
  return {
    status: value["status"],
    expires_at: value["expires_at"],
    current_question_index:
      typeof value["current_question_index"] === "number" ? value["current_question_index"] : 0,
    answered_count: typeof value["answered_count"] === "number" ? value["answered_count"] : 0,
    total_questions: typeof value["total_questions"] === "number" ? value["total_questions"] : 50,
    ...(questionId === undefined ? {} : { question_id: questionId }),
    ...(questionText === undefined ? {} : { question: questionText }),
    ...(options === undefined ? {} : { options }),
  };
}

function ExamPage() {
  const { attemptId } = Route.useParams();
  const navigate = useNavigate();
  const [question, setQuestion] = useState<ExamQuestion | null>(null);
  const [selected, setSelected] = useState("");
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const loadQuestion = useCallback(async () => {
    const result = await getAttemptQuestion({ data: { attemptId } });
    const next = parseQuestion(result);
    setQuestion(next);
    setSelected("");
    if (next.status !== "in_progress") {
      await navigate({ to: "/result/$attemptId", params: { attemptId }, replace: true });
    }
  }, [attemptId, navigate]);

  useEffect(() => {
    let active = true;
    void loadQuestion()
      .catch((loadError: unknown) => {
        if (active)
          setError(loadError instanceof Error ? loadError.message : "Unable to load the exam.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loadQuestion]);

  useEffect(() => {
    if (!question?.expires_at) return;
    const updateTime = () =>
      setSecondsLeft(Math.max(0, Math.ceil((Date.parse(question.expires_at) - Date.now()) / 1000)));
    updateTime();
    const interval = window.setInterval(updateTime, 1000);
    return () => window.clearInterval(interval);
  }, [question?.expires_at]);

  const finish = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await submitAttempt({ data: { attemptId } });
      await navigate({ to: "/result/$attemptId", params: { attemptId }, replace: true });
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Unable to submit the test.");
      setBusy(false);
    }
  }, [attemptId, busy, navigate]);

  useEffect(() => {
    if (secondsLeft === 0 && question?.status === "in_progress" && !loading) void finish();
  }, [finish, loading, question?.status, secondsLeft]);

  async function lockAnswer() {
    if (!selected || busy) return;
    setBusy(true);
    setError("");
    try {
      await confirmAnswer({ data: { attemptId, option: selected as "A" | "B" | "C" | "D" } });
      await loadQuestion();
    } catch (answerError) {
      setError(answerError instanceof Error ? answerError.message : "Unable to lock this answer.");
    } finally {
      setBusy(false);
    }
  }

  async function skip() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await skipQuestion({ data: { attemptId } });
      await loadQuestion();
    } catch (skipError) {
      setError(skipError instanceof Error ? skipError.message : "Unable to skip this question.");
    } finally {
      setBusy(false);
    }
  }

  const formattedTime = useMemo(() => {
    const mins = Math.floor(secondsLeft / 60)
      .toString()
      .padStart(2, "0");
    const secs = (secondsLeft % 60).toString().padStart(2, "0");
    return `${mins}:${secs}`;
  }, [secondsLeft]);

  if (loading)
    return (
      <main className="grid min-h-screen place-items-center text-muted-foreground">
        Loading your exam…
      </main>
    );
  if (!question)
    return (
      <main className="grid min-h-screen place-items-center px-4">
        <p role="alert" className="max-w-lg rounded-xl bg-destructive/10 p-5 text-destructive">
          {error || "Unable to load this attempt."}
        </p>
      </main>
    );
  const questionNumber = question.current_question_index + 1;
  const remaining = question.total_questions - question.current_question_index;

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-5xl">
        <header className="mb-7 flex flex-wrap items-center justify-between gap-4 rounded-2xl border bg-white px-5 py-4 shadow-sm">
          <div>
            <p className="text-sm font-semibold text-sky-700">PDC TIMED EXAM</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {question.answered_count} answers locked · {remaining} questions remaining
            </p>
          </div>
          <div
            className={`rounded-xl px-4 py-2 text-right ${secondsLeft < 300 ? "bg-rose-50 text-rose-800" : "bg-slate-100"}`}
            aria-live="polite"
          >
            <span className="block text-xs uppercase tracking-wide">Time remaining</span>
            <strong className="font-mono text-2xl tabular-nums">{formattedTime}</strong>
          </div>
        </header>
        <div className="mb-5 h-2 overflow-hidden rounded-full bg-slate-200">
          <div
            className="h-full rounded-full bg-sky-700 transition-all"
            style={{
              width: `${Math.min(100, (question.current_question_index / question.total_questions) * 100)}%`,
            }}
          />
        </div>
        <section className="rounded-3xl border bg-white p-6 shadow-sm sm:p-10">
          {question.question ? (
            <>
              <p className="text-sm font-semibold text-muted-foreground">
                QUESTION {questionNumber} OF {question.total_questions}
              </p>
              <h1 className="mt-4 whitespace-pre-wrap text-xl font-semibold leading-relaxed sm:text-2xl">
                {question.question}
              </h1>
              <fieldset className="mt-8 space-y-3">
                <legend className="sr-only">Select an answer</legend>
                {Object.entries(question.options ?? {}).map(([letter, text]) => (
                  <label
                    key={letter}
                    className={`flex cursor-pointer items-start gap-4 rounded-2xl border p-4 transition hover:border-primary/50 hover:bg-slate-50 ${selected === letter ? "border-primary bg-primary/5 ring-1 ring-primary" : ""}`}
                  >
                    <input
                      className="mt-1 size-4 accent-slate-900"
                      type="radio"
                      name="answer"
                      value={letter}
                      checked={selected === letter}
                      onChange={() => setSelected(letter)}
                    />
                    <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-slate-100 text-sm font-semibold">
                      {letter}
                    </span>
                    <span className="leading-6">{text}</span>
                  </label>
                ))}
              </fieldset>
            </>
          ) : (
            <div className="py-10 text-center">
              <h1 className="text-2xl font-semibold">All questions visited</h1>
              <p className="mt-2 text-muted-foreground">
                Review the count of locked answers, then submit to receive your result.
              </p>
            </div>
          )}
          {error && (
            <p
              role="alert"
              className="mt-5 rounded-xl bg-destructive/10 p-4 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          <div className="mt-8 flex flex-wrap justify-between gap-3 border-t pt-6">
            <Button
              variant="outline"
              disabled={busy || !question.question}
              onClick={() => void skip()}
            >
              Skip question
            </Button>
            {question.question ? (
              <Button disabled={busy || !selected} onClick={() => void lockAnswer()}>
                {busy ? "Locking…" : "Lock answer and continue"}
              </Button>
            ) : (
              <Button disabled={busy} onClick={() => void finish()}>
                {busy ? "Submitting…" : "Submit exam"}
              </Button>
            )}
          </div>
          <p className="mt-4 text-center text-xs text-muted-foreground">
            Once locked, an answer cannot be changed. Skipped questions stay unanswered.
          </p>
        </section>
      </div>
    </main>
  );
}
