import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { getStudentResult } from "@/lib/pdc.functions";

export const Route = createFileRoute("/result/$attemptId")({
  component: ResultPage,
});

function ResultPage() {
  const { attemptId } = Route.useParams();
  const [result, setResult] = useState<Awaited<ReturnType<typeof getStudentResult>> | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void getStudentResult({ data: { attemptId } })
      .then((data) => {
        if (active) setResult(data);
      })
      .catch((loadError: unknown) => {
        if (active)
          setError(loadError instanceof Error ? loadError.message : "Unable to load your result.");
      });
    return () => {
      active = false;
    };
  }, [attemptId]);

  if (error)
    return (
      <main className="grid min-h-screen place-items-center px-4">
        <section className="max-w-lg rounded-2xl border bg-white p-8 text-center">
          <p role="alert" className="text-destructive">
            {error}
          </p>
          <Link to="/">
            <Button className="mt-5">Return to portal</Button>
          </Link>
        </section>
      </main>
    );
  if (!result)
    return (
      <main className="grid min-h-screen place-items-center text-muted-foreground">
        Loading your result…
      </main>
    );

  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 px-4 py-12">
      <section className="w-full max-w-xl rounded-3xl border bg-white p-8 text-center shadow-sm sm:p-12">
        <span
          className={`mx-auto grid size-16 place-items-center rounded-2xl text-2xl font-semibold ${result.passed ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}
        >
          {result.passed ? "✓" : "—"}
        </span>
        <p className="mt-6 text-sm font-semibold uppercase tracking-[0.18em] text-sky-700">
          Assessment complete
        </p>
        <h1 className="mt-2 text-3xl font-semibold">
          {result.passed ? "Well done" : "Result recorded"}
        </h1>
        <p className="mt-3 text-muted-foreground">
          {result.status === "expired"
            ? "The deadline passed and your submitted answers were graded."
            : "Your confirmed answers have been graded."}
        </p>
        <div className="my-8 rounded-2xl bg-slate-50 p-6">
          <p className="text-5xl font-semibold tabular-nums">
            {result.marks_obtained ?? 0}
            <span className="text-xl font-normal text-muted-foreground"> / 50</span>
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {result.percentage ?? 0}% · {result.passed ? "Passed" : "Not passed"}
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          Submitted {result.submitted_at ? new Date(result.submitted_at).toLocaleString() : "—"}
        </p>
        <Link to="/" className="mt-7 inline-flex">
          <Button>Return to student portal</Button>
        </Link>
      </section>
    </main>
  );
}
