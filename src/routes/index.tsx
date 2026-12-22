import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  ClipboardList,
  FileSpreadsheet,
  GraduationCap,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import {
  claimInitialAdmin,
  createImportedTest,
  deleteDraftQuestion,
  deleteDraftTest,
  getAdminDashboard,
  getAdminResults,
  getDraftQuestions,
  getPortalState,
  publishTest,
  startAttempt,
  updateDraftQuestion,
} from "@/lib/pdc.functions";
import {
  downloadMcqTemplate,
  parseMcqWorkbook,
  type ImportPreview,
  type ImportedQuestion,
} from "@/lib/mcq-import";

export const Route = createFileRoute("/")({
  component: HomePage,
});

type Session = NonNullable<Awaited<ReturnType<typeof supabase.auth.getSession>>["data"]["session"]>;
type PortalState = Awaited<ReturnType<typeof getPortalState>>;
type Dashboard = Awaited<ReturnType<typeof getAdminDashboard>>;
type AdminResults = Awaited<ReturnType<typeof getAdminResults>>;
type Question = NonNullable<Awaited<ReturnType<typeof getDraftQuestions>>>[number];
type AdminSection = "overview" | "tests" | "import" | "results";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function downloadResults(results: AdminResults): void {
  const rows = [
    [
      "Student",
      "Registration number",
      "Test",
      "Course",
      "Status",
      "Marks",
      "Percentage",
      "Passed",
      "Submitted at",
    ],
    ...results.map((result) => {
      const profile = Array.isArray(result.profiles) ? result.profiles[0] : result.profiles;
      const test = Array.isArray(result.tests) ? result.tests[0] : result.tests;
      return [
        profile?.full_name ?? "",
        profile?.registration_number ?? "",
        test?.title ?? "",
        test?.course_name ?? "",
        result.status,
        result.marks_obtained ?? "",
        result.percentage ?? "",
        result.passed === null ? "" : result.passed ? "Yes" : "No",
        result.submitted_at ?? "",
      ];
    }),
  ];
  const csv = rows
    .map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(","))
    .join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "pdc-test-results.csv";
  anchor.click();
  URL.revokeObjectURL(url);
}

function HomePage() {
  const navigate = useNavigate();
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [portal, setPortal] = useState<PortalState | null>(null);
  const [portalLoading, setPortalLoading] = useState(false);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [results, setResults] = useState<AdminResults>([]);
  const [section, setSection] = useState<AdminSection>("overview");
  const [authMode, setAuthMode] = useState<"signin" | "register">("signin");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [projectorMode, setProjectorMode] = useState(false);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [draftQuestions, setDraftQuestions] = useState<Question[]>([]);
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const [editingQuestion, setEditingQuestion] = useState<ImportedQuestion | null>(null);
  const [metadata, setMetadata] = useState({
    title: "",
    course_name: "",
    duration_minutes: 60,
    passing_marks: 25,
    allow_reattempts: false,
    shuffle_questions: true,
    shuffle_options: true,
  });

  const refreshAdmin = useCallback(async () => {
    const [nextDashboard, nextResults] = await Promise.all([
      getAdminDashboard(),
      getAdminResults(),
    ]);
    setDashboard(nextDashboard);
    setResults(nextResults);
  }, []);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setError("");
    });
    void supabase.auth
      .getSession()
      .then(({ data: sessionData, error: sessionError }) => {
        if (sessionError) throw sessionError;
        setSession(sessionData.session);
      })
      .catch((sessionError: unknown) => setError(messageOf(sessionError)))
      .finally(() => setSessionReady(true));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) {
      setPortal(null);
      setDashboard(null);
      setResults([]);
      return;
    }
    let active = true;
    setPortalLoading(true);
    void getPortalState()
      .then(async (state) => {
        if (!active) return;
        setPortal(state);
        if (state.role === "admin") await refreshAdmin();
      })
      .catch((loadError: unknown) => {
        if (active) setError(messageOf(loadError));
      })
      .finally(() => {
        if (active) setPortalLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session, refreshAdmin]);

  useEffect(() => {
    if (portal?.role !== "admin") return;
    const channel = supabase
      .channel("pdc-admin-attempt-updates")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "attempts" },
        () => void refreshAdmin().catch((loadError: unknown) => setError(messageOf(loadError))),
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          setError(
            "Live results are temporarily unavailable. Use Refresh to reload the dashboard.",
          );
        }
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [portal?.role, refreshAdmin]);

  const currentQuestion = useMemo(
    () => draftQuestions.find((question) => question.id === selectedDraftId) ?? null,
    [draftQuestions, selectedDraftId],
  );

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    try {
      if (authMode === "register") {
        const fullName = String(form.get("fullName") ?? "").trim();
        const registrationNumber = String(form.get("registrationNumber") ?? "").trim();
        if (fullName.length < 2 || registrationNumber.length < 2) {
          throw new Error("Enter your full name and registration number.");
        }
        const { data, error: signUpError } = await supabase.auth.signUp({
          email,
          password,
          options: {
            data: {
              full_name: fullName,
              registration_number: registrationNumber,
            },
          },
        });
        if (signUpError) throw signUpError;
        if (!data.session) {
          setNotice(
            "Registration created. Check your email to confirm your account, then sign in.",
          );
        }
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
        if (signInError) throw signInError;
      }
    } catch (authError) {
      setError(messageOf(authError));
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    setBusy(true);
    setError("");
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) setError(signOutError.message);
    setBusy(false);
  }

  async function handleClaimAdmin() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await claimInitialAdmin();
      setNotice("Administrator access is ready.");
      const state = await getPortalState();
      setPortal(state);
      await refreshAdmin();
    } catch (claimError) {
      setError(messageOf(claimError));
    } finally {
      setBusy(false);
    }
  }

  async function loadDraftQuestions(testId: string) {
    setSelectedDraftId(testId);
    setEditingQuestion(null);
    setError("");
    try {
      setDraftQuestions(await getDraftQuestions({ data: { testId } }));
    } catch (loadError) {
      setError(messageOf(loadError));
    }
  }

  async function saveQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentQuestion || !editingQuestion) return;
    setBusy(true);
    setError("");
    try {
      await updateDraftQuestion({
        data: {
          testId: currentQuestion.test_id,
          questionId: currentQuestion.id,
          question: editingQuestion,
        },
      });
      setDraftQuestions(await getDraftQuestions({ data: { testId: currentQuestion.test_id } }));
      setNotice(`Question ${currentQuestion.question_number} saved.`);
    } catch (saveError) {
      setError(messageOf(saveError));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteQuestion(question: Question) {
    if (
      !window.confirm(
        `Delete question ${question.question_number}? The test will need 50 questions before it can be published.`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await deleteDraftQuestion({ data: { testId: question.test_id, questionId: question.id } });
      setDraftQuestions(await getDraftQuestions({ data: { testId: question.test_id } }));
      setSelectedDraftId(question.test_id);
      setEditingQuestion(null);
      setNotice(`Question ${question.question_number} deleted from the draft.`);
    } catch (deleteError) {
      setError(messageOf(deleteError));
    } finally {
      setBusy(false);
    }
  }

  async function handleImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    if (!importPreview || importPreview.errors.length > 0) {
      setError("Choose and validate a workbook with exactly 50 complete questions first.");
      return;
    }
    setBusy(true);
    try {
      await createImportedTest({ data: { test: metadata, questions: importPreview.questions } });
      setImportPreview(null);
      setMetadata({
        title: "",
        course_name: "",
        duration_minutes: 60,
        passing_marks: 25,
        allow_reattempts: false,
        shuffle_questions: true,
        shuffle_options: true,
      });
      await refreshAdmin();
      setSection("tests");
      setNotice("Test and 50 questions were saved as an unpublished draft.");
    } catch (importError) {
      setError(messageOf(importError));
    } finally {
      setBusy(false);
    }
  }

  async function handlePublish(testId: string) {
    setBusy(true);
    setError("");
    try {
      await publishTest({ data: { testId } });
      await refreshAdmin();
      setNotice("Test published.");
    } catch (publishError) {
      setError(messageOf(publishError));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTest(testId: string) {
    if (!window.confirm("Delete this draft and all of its questions?")) return;
    setBusy(true);
    setError("");
    try {
      await deleteDraftTest({ data: { testId } });
      await refreshAdmin();
      setNotice("Draft deleted.");
    } catch (deleteError) {
      setError(messageOf(deleteError));
    } finally {
      setBusy(false);
    }
  }

  async function beginOrResumeTest() {
    if (!portal?.publishedTest) return;
    setBusy(true);
    setError("");
    try {
      const attempt = await startAttempt({ data: { testId: portal.publishedTest.id } });
      if (!isRecord(attempt)) throw new Error("The test did not return an attempt.");
      const attemptId = attempt["attempt_id"];
      if (typeof attemptId === "string") {
        await navigate({ to: "/exam/$attemptId", params: { attemptId } });
      } else {
        await getPortalState().then(setPortal);
        setNotice("Your latest result is shown below. This test does not allow another attempt.");
      }
    } catch (startError) {
      setError(messageOf(startError));
    } finally {
      setBusy(false);
    }
  }

  if (!sessionReady) {
    return (
      <main className="grid min-h-screen place-items-center text-sm text-muted-foreground">
        Loading secure PDC access…
      </main>
    );
  }

  if (!session) {
    return (
      <main className="min-h-screen bg-[radial-gradient(ellipse_at_top_right,_var(--tw-gradient-stops))] from-sky-100 via-background to-background px-4 py-10 sm:px-8">
        <div className="mx-auto grid min-h-[calc(100vh-5rem)] max-w-6xl items-center gap-12 lg:grid-cols-[1.1fr_0.9fr]">
          <section className="max-w-xl">
            <div className="mb-8 inline-flex items-center gap-3 rounded-full border bg-white/80 px-4 py-2 shadow-sm">
              <span className="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground">
                <GraduationCap size={20} />
              </span>
              <span className="text-sm font-bold tracking-wide">PDC · ONLINE ASSESSMENT</span>
            </div>
            <p className="mb-4 text-sm font-semibold uppercase tracking-[0.22em] text-sky-700">
              Focused learning. Fair assessment.
            </p>
            <h1 className="text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">
              A clearer way to take your next test.
            </h1>
            <p className="mt-6 max-w-lg text-lg leading-8 text-muted-foreground">
              Sign in to continue a timed exam, or register with your full name and registration
              number to get started.
            </p>
            <div className="mt-10 flex flex-wrap gap-3 text-sm text-muted-foreground">
              <span className="flex items-center gap-2 rounded-full border bg-white px-4 py-2">
                <ShieldCheck size={17} /> Secure sign-in
              </span>
              <span className="flex items-center gap-2 rounded-full border bg-white px-4 py-2">
                <CheckCircle2 size={17} /> Locked answers
              </span>
              <span className="flex items-center gap-2 rounded-full border bg-white px-4 py-2">
                <Activity size={17} /> Timed exams
              </span>
            </div>
          </section>

          <section className="mx-auto w-full max-w-md rounded-3xl border bg-card p-7 shadow-xl shadow-slate-900/5 sm:p-9">
            <div className="mb-7">
              <h2 className="text-2xl font-semibold">
                {authMode === "signin" ? "Welcome back" : "Create your student account"}
              </h2>
              <p className="mt-2 text-sm text-muted-foreground">
                {authMode === "signin"
                  ? "Sign in with your email and password."
                  : "Your profile stores only your full name and registration number."}
              </p>
            </div>
            <form className="space-y-4" onSubmit={handleAuth}>
              {authMode === "register" && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="fullName">Full name</Label>
                    <Input
                      id="fullName"
                      name="fullName"
                      autoComplete="name"
                      minLength={2}
                      maxLength={120}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="registrationNumber">Registration number</Label>
                    <Input
                      id="registrationNumber"
                      name="registrationNumber"
                      autoComplete="off"
                      minLength={2}
                      maxLength={40}
                      required
                    />
                  </div>
                </>
              )}
              <div className="space-y-2">
                <Label htmlFor="email">Email address</Label>
                <Input id="email" name="email" type="email" autoComplete="email" required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete={authMode === "signin" ? "current-password" : "new-password"}
                  minLength={8}
                  required
                />
              </div>
              {error && (
                <p
                  role="alert"
                  className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive"
                >
                  {error}
                </p>
              )}
              {notice && (
                <p
                  role="status"
                  className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
                >
                  {notice}
                </p>
              )}
              <Button className="w-full" size="lg" disabled={busy}>
                {busy ? "Please wait…" : authMode === "signin" ? "Sign in" : "Create account"}
                <ArrowRight className="ml-2" size={17} />
              </Button>
            </form>
            <p className="mt-6 text-center text-sm text-muted-foreground">
              {authMode === "signin" ? "New to PDC?" : "Already registered?"}{" "}
              <button
                className="font-semibold text-primary underline-offset-4 hover:underline"
                onClick={() => {
                  setAuthMode(authMode === "signin" ? "register" : "signin");
                  setError("");
                  setNotice("");
                }}
              >
                {authMode === "signin" ? "Create an account" : "Sign in"}
              </button>
            </p>
          </section>
        </div>
      </main>
    );
  }

  if (portalLoading || !portal) {
    return (
      <main className="grid min-h-screen place-items-center text-sm text-muted-foreground">
        Checking your account permissions…
      </main>
    );
  }

  const profileName = portal.profile?.full_name ?? "PDC account";
  const stats = isRecord(dashboard?.stats) ? dashboard.stats : {};
  const cards = [
    ["Registered students", stats["total_students"], Users],
    ["Currently attempting", stats["students_attempting"], Activity],
    ["Submitted", stats["students_submitted"], ClipboardList],
    ["Passed", stats["students_passed"], CheckCircle2],
    ["Average marks", stats["average_marks"], BookOpenCheck],
  ] as const;

  return (
    <main className={`min-h-screen bg-slate-50 ${projectorMode ? "text-lg" : ""}`}>
      <header className="sticky top-0 z-30 border-b bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-8">
          <Link to="/" className="flex items-center gap-3 font-semibold">
            <span className="grid size-10 place-items-center rounded-xl bg-primary text-primary-foreground">
              <GraduationCap size={21} />
            </span>
            <span>
              <span className="block leading-tight">PDC Online</span>
              <span className="text-xs font-normal text-muted-foreground">
                {portal.role === "admin" ? "Administrator console" : "Student portal"}
              </span>
            </span>
          </Link>
          <div className="flex items-center gap-3">
            <span className="hidden text-sm font-medium sm:block">{profileName}</span>
            {portal.role === "admin" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setProjectorMode((enabled) => !enabled)}
              >
                {projectorMode ? "Exit projector" : "Projector view"}
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void handleSignOut()}>
              <LogOut size={17} className="mr-2" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
        {error && (
          <div
            role="alert"
            className="mb-5 flex items-center justify-between gap-4 rounded-xl border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive"
          >
            <span>{error}</span>
            <button aria-label="Dismiss error" onClick={() => setError("")}>
              ×
            </button>
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="mb-5 flex items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
          >
            <span>{notice}</span>
            <button aria-label="Dismiss message" onClick={() => setNotice("")}>
              ×
            </button>
          </div>
        )}

        {portal.role === "student" ? (
          <StudentHome
            portal={portal}
            busy={busy}
            onStart={() => void beginOrResumeTest()}
            onClaim={() => void handleClaimAdmin()}
          />
        ) : (
          <div className="grid gap-8 lg:grid-cols-[220px_minmax(0,1fr)]">
            <aside className="flex gap-2 overflow-auto lg:flex-col lg:overflow-visible">
              {(
                [
                  ["overview", "Overview", Activity],
                  ["tests", "Test management", ClipboardList],
                  ["import", "Excel import", FileSpreadsheet],
                  ["results", "Results & export", Users],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  onClick={() => setSection(id)}
                  className={`flex shrink-0 items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium transition ${section === id ? "bg-primary text-primary-foreground shadow-sm" : "bg-white text-muted-foreground hover:bg-slate-100 hover:text-foreground"}`}
                >
                  <Icon size={18} />
                  {label}
                </button>
              ))}
            </aside>

            <section className="min-w-0">
              {section === "overview" && (
                <>
                  <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <p className="text-sm font-semibold text-sky-700">PDC ADMINISTRATION</p>
                      <h1 className="mt-1 text-3xl font-semibold tracking-tight">Dashboard</h1>
                      <p className="mt-2 text-muted-foreground">
                        Live activity and assessment health.
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      onClick={() =>
                        void refreshAdmin().catch((refreshError: unknown) =>
                          setError(messageOf(refreshError)),
                        )
                      }
                    >
                      <RefreshCw size={16} className="mr-2" />
                      Refresh
                    </Button>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
                    {cards.map(([label, value, Icon]) => (
                      <article key={label} className="rounded-2xl border bg-white p-5 shadow-sm">
                        <div className="flex items-center justify-between text-sm text-muted-foreground">
                          <span>{label}</span>
                          <Icon size={18} />
                        </div>
                        <p className="mt-5 text-3xl font-semibold tabular-nums">
                          {typeof value === "number" ? value : "—"}
                        </p>
                      </article>
                    ))}
                  </div>
                  <div className="mt-7 grid gap-5 xl:grid-cols-2">
                    <section className="rounded-2xl border bg-white p-6">
                      <h2 className="font-semibold">Assessment</h2>
                      {portal.publishedTest ? (
                        <div className="mt-4">
                          <p className="text-lg font-medium">{portal.publishedTest.title}</p>
                          <p className="mt-1 text-sm text-muted-foreground">
                            {portal.publishedTest.course_name} ·{" "}
                            {portal.publishedTest.duration_minutes} minutes
                          </p>
                          <span className="mt-4 inline-flex rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
                            Published
                          </span>
                        </div>
                      ) : (
                        <p className="mt-4 text-sm text-muted-foreground">
                          No test is currently published.
                        </p>
                      )}
                    </section>
                    <section className="rounded-2xl border bg-white p-6">
                      <h2 className="font-semibold">Quick actions</h2>
                      <div className="mt-4 flex flex-wrap gap-3">
                        <Button onClick={() => setSection("import")}>
                          <Plus size={16} className="mr-2" />
                          Import a test
                        </Button>
                        <Button variant="outline" onClick={() => setSection("results")}>
                          <ArrowDownToLine size={16} className="mr-2" />
                          View results
                        </Button>
                      </div>
                    </section>
                  </div>
                </>
              )}

              {section === "tests" && (
                <div>
                  <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="text-3xl font-semibold tracking-tight">Test management</h1>
                      <p className="mt-2 text-muted-foreground">
                        Publish only a complete 50-question draft.
                      </p>
                    </div>
                    <Button onClick={() => setSection("import")}>
                      <Plus size={16} className="mr-2" />
                      New test
                    </Button>
                  </div>
                  <div className="space-y-4">
                    {dashboard?.tests.map((test) => {
                      const count = Array.isArray(test.questions)
                        ? (test.questions[0]?.count ?? 0)
                        : 0;
                      return (
                        <article
                          key={test.id}
                          className="rounded-2xl border bg-white p-5 shadow-sm sm:flex sm:items-center sm:justify-between sm:gap-6"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-3">
                              <h2 className="font-semibold">{test.title}</h2>
                              <span
                                className={`rounded-full px-3 py-1 text-xs font-medium ${test.status === "published" ? "bg-emerald-50 text-emerald-800" : test.status === "draft" ? "bg-amber-50 text-amber-800" : "bg-slate-100 text-slate-700"}`}
                              >
                                {test.status}
                              </span>
                            </div>
                            <p className="mt-2 text-sm text-muted-foreground">
                              {test.course_name} · {test.duration_minutes} min · {count}/50
                              questions
                            </p>
                          </div>
                          <div className="mt-4 flex flex-wrap gap-2 sm:mt-0">
                            {test.status === "draft" && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => void loadDraftQuestions(test.id)}
                                >
                                  Edit questions
                                </Button>
                                <Button
                                  size="sm"
                                  disabled={count !== 50 || busy}
                                  onClick={() => void handlePublish(test.id)}
                                >
                                  Publish
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => void handleDeleteTest(test.id)}
                                >
                                  <Trash2 size={16} />
                                </Button>
                              </>
                            )}
                          </div>
                        </article>
                      );
                    })}
                    {!dashboard?.tests.length && (
                      <div className="rounded-2xl border border-dashed bg-white p-10 text-center text-muted-foreground">
                        No tests yet. Import an Excel workbook to create your first draft.
                      </div>
                    )}
                  </div>
                  {selectedDraftId && (
                    <DraftQuestionEditor
                      questions={draftQuestions}
                      currentQuestion={currentQuestion}
                      editingQuestion={editingQuestion}
                      setEditingQuestion={setEditingQuestion}
                      onSave={saveQuestion}
                      onDelete={handleDeleteQuestion}
                      busy={busy}
                    />
                  )}
                </div>
              )}

              {section === "import" && (
                <section className="rounded-2xl border bg-white p-6 shadow-sm sm:p-8">
                  <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <p className="text-sm font-semibold text-sky-700">EXCEL WORKFLOW</p>
                      <h1 className="mt-1 text-3xl font-semibold tracking-tight">Import a test</h1>
                      <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
                        The workbook must contain one worksheet named MCQs with the exact template
                        headers and exactly 50 complete question rows.
                      </p>
                    </div>
                    <Button variant="outline" onClick={downloadMcqTemplate}>
                      <ArrowDownToLine size={16} className="mr-2" />
                      Download template
                    </Button>
                  </div>
                  <form onSubmit={handleImport} className="space-y-6">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="test-title">Test title</Label>
                        <Input
                          id="test-title"
                          value={metadata.title}
                          maxLength={180}
                          required
                          onChange={(event) =>
                            setMetadata({ ...metadata, title: event.target.value })
                          }
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="course-name">Course name</Label>
                        <Input
                          id="course-name"
                          value={metadata.course_name}
                          maxLength={180}
                          required
                          onChange={(event) =>
                            setMetadata({ ...metadata, course_name: event.target.value })
                          }
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="duration">Duration (minutes)</Label>
                        <Input
                          id="duration"
                          type="number"
                          min={1}
                          max={600}
                          value={metadata.duration_minutes}
                          required
                          onChange={(event) =>
                            setMetadata({
                              ...metadata,
                              duration_minutes: Number(event.target.value),
                            })
                          }
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="passing">Passing marks (out of 50)</Label>
                        <Input
                          id="passing"
                          type="number"
                          min={0}
                          max={50}
                          value={metadata.passing_marks}
                          required
                          onChange={(event) =>
                            setMetadata({ ...metadata, passing_marks: Number(event.target.value) })
                          }
                        />
                      </div>
                    </div>
                    <div className="grid gap-3 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-3">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={metadata.allow_reattempts}
                          onChange={(event) =>
                            setMetadata({ ...metadata, allow_reattempts: event.target.checked })
                          }
                        />
                        Allow reattempts
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={metadata.shuffle_questions}
                          onChange={(event) =>
                            setMetadata({ ...metadata, shuffle_questions: event.target.checked })
                          }
                        />
                        Shuffle questions
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={metadata.shuffle_options}
                          onChange={(event) =>
                            setMetadata({ ...metadata, shuffle_options: event.target.checked })
                          }
                        />
                        Shuffle options
                      </label>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="mcq-file">Excel workbook (.xlsx or .xls)</Label>
                      <Input
                        id="mcq-file"
                        type="file"
                        accept=".xlsx,.xls"
                        required
                        onChange={async (event) => {
                          const file = event.target.files?.[0];
                          setImportPreview(null);
                          setError("");
                          if (!file) return;
                          if (!/\.(xlsx|xls)$/i.test(file.name)) {
                            setError("Choose an .xlsx or .xls workbook.");
                            return;
                          }
                          try {
                            setImportPreview(parseMcqWorkbook(await file.arrayBuffer()));
                          } catch (parseError) {
                            setError(messageOf(parseError));
                          }
                        }}
                      />
                    </div>
                    {importPreview && <ImportPreviewPanel preview={importPreview} />}
                    <Button disabled={busy || !importPreview || importPreview.errors.length > 0}>
                      {busy ? "Saving test…" : "Validate and save draft"}
                      <ArrowRight className="ml-2" size={16} />
                    </Button>
                  </form>
                </section>
              )}

              {section === "results" && (
                <section className="rounded-2xl border bg-white p-6 shadow-sm sm:p-8">
                  <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <p className="text-sm font-semibold text-sky-700">ADMIN-ONLY VIEW</p>
                      <h1 className="mt-1 text-3xl font-semibold tracking-tight">
                        Student results
                      </h1>
                      <p className="mt-2 text-sm text-muted-foreground">
                        Results refresh as attempts are submitted. Student profile data is limited
                        to name and registration number.
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      onClick={() => downloadResults(results)}
                      disabled={!results.length}
                    >
                      <ArrowDownToLine size={16} className="mr-2" />
                      Export CSV
                    </Button>
                  </div>
                  <div className="overflow-x-auto rounded-xl border">
                    <table className="w-full min-w-[760px] text-left text-sm">
                      <thead className="bg-slate-50 text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                          {[
                            "Student",
                            "Registration",
                            "Assessment",
                            "Status",
                            "Marks",
                            "Result",
                          ].map((item) => (
                            <th className="px-4 py-3 font-medium" key={item}>
                              {item}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {results.map((result) => {
                          const student = Array.isArray(result.profiles)
                            ? result.profiles[0]
                            : result.profiles;
                          const test = Array.isArray(result.tests) ? result.tests[0] : result.tests;
                          return (
                            <tr key={result.id}>
                              <td className="px-4 py-3 font-medium">{student?.full_name ?? "—"}</td>
                              <td className="px-4 py-3">{student?.registration_number ?? "—"}</td>
                              <td className="px-4 py-3">{test?.title ?? "—"}</td>
                              <td className="px-4 py-3 capitalize">
                                {result.status.replace("_", " ")}
                              </td>
                              <td className="px-4 py-3 tabular-nums">
                                {result.marks_obtained ?? "—"}/50
                              </td>
                              <td className="px-4 py-3">
                                {result.passed === null
                                  ? "—"
                                  : result.passed
                                    ? "Passed"
                                    : "Not passed"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {!results.length && (
                      <p className="p-8 text-center text-sm text-muted-foreground">
                        No student attempts are available yet.
                      </p>
                    )}
                  </div>
                  <p className="mt-4 text-xs text-muted-foreground">
                    Email addresses are intentionally not read from student profiles. To add email
                    access for authorized administrators, the Cloud database needs an admin-only
                    results function.
                  </p>
                </section>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  );
}

function StudentHome({
  portal,
  busy,
  onStart,
  onClaim,
}: {
  portal: PortalState;
  busy: boolean;
  onStart: () => void;
  onClaim: () => void;
}) {
  const test = portal.publishedTest;
  const attempt = portal.latestAttempt;
  const completed = attempt && attempt.status !== "in_progress";
  const canRetry = test?.allow_reattempts ?? false;
  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-8">
        <p className="text-sm font-semibold text-sky-700">STUDENT PORTAL</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight sm:text-4xl">
          Welcome, {portal.profile?.full_name ?? "student"}
        </h1>
        <p className="mt-2 text-muted-foreground">
          Registration number: {portal.profile?.registration_number ?? "—"}
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1.4fr_0.8fr]">
        <section className="rounded-3xl border bg-white p-7 shadow-sm sm:p-9">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-sky-50 text-sky-800">
            <BookOpenCheck size={23} />
          </div>
          <h2 className="mt-5 text-2xl font-semibold">
            {test?.title ?? "No test is open right now"}
          </h2>
          <p className="mt-2 text-muted-foreground">
            {test
              ? `${test.course_name} · ${test.duration_minutes} minutes · 50 questions`
              : "Check back when an administrator publishes the next assessment."}
          </p>
          {test && (
            <div className="mt-6 grid gap-3 rounded-2xl bg-slate-50 p-5 text-sm sm:grid-cols-3">
              <div>
                <span className="block text-muted-foreground">Questions</span>
                <b className="mt-1 block">50</b>
              </div>
              <div>
                <span className="block text-muted-foreground">Duration</span>
                <b className="mt-1 block">{test.duration_minutes} min</b>
              </div>
              <div>
                <span className="block text-muted-foreground">Passing score</span>
                <b className="mt-1 block">{test.passing_marks}/50</b>
              </div>
            </div>
          )}
          {test && !completed && (
            <Button className="mt-6" size="lg" disabled={busy} onClick={onStart}>
              {attempt?.status === "in_progress" ? "Resume test" : "Start test"}
              <ArrowRight className="ml-2" size={17} />
            </Button>
          )}
          {test && completed && canRetry && (
            <Button className="mt-6" size="lg" disabled={busy} onClick={onStart}>
              Start another attempt
              <ArrowRight className="ml-2" size={17} />
            </Button>
          )}
          {test && completed && !canRetry && (
            <p className="mt-6 text-sm text-muted-foreground">
              Your attempt has been submitted. Reattempts are not enabled for this test.
            </p>
          )}
        </section>
        <section className="rounded-3xl border bg-white p-7 shadow-sm">
          <div className="flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-xl bg-emerald-50 text-emerald-800">
              <CheckCircle2 size={19} />
            </span>
            <h2 className="font-semibold">Latest result</h2>
          </div>
          {completed ? (
            <>
              <p className="mt-6 text-4xl font-semibold tabular-nums">
                {attempt.marks_obtained ?? "—"}
                <span className="text-lg font-normal text-muted-foreground"> / 50</span>
              </p>
              <p className="mt-2 text-sm text-muted-foreground">
                {attempt.passed ? "Passed" : "Not passed"} · {attempt.percentage ?? 0}%
              </p>
              <Link
                className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline"
                to="/result/$attemptId"
                params={{ attemptId: attempt.id }}
              >
                View result details
                <ArrowRight size={15} />
              </Link>
            </>
          ) : (
            <p className="mt-5 text-sm text-muted-foreground">
              {attempt?.status === "in_progress"
                ? "You have an exam in progress. Resume it when ready."
                : "Your result will appear here after you complete an exam."}
            </p>
          )}
        </section>
      </div>
      <section className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border bg-white px-6 py-5">
        <div>
          <h2 className="font-semibold">First administrator setup</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Only the first registered account can claim initial admin access. The database enforces
            eligibility.
          </p>
        </div>
        <Button variant="outline" disabled={busy} onClick={onClaim}>
          <ShieldCheck size={16} className="mr-2" />
          Claim initial admin
        </Button>
      </section>
    </div>
  );
}

function ImportPreviewPanel({ preview }: { preview: ImportPreview }) {
  return (
    <section className="rounded-2xl border bg-slate-50 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Workbook validation</h2>
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold ${preview.errors.length ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"}`}
        >
          {preview.errors.length
            ? `${preview.errors.length} issue(s)`
            : `${preview.questions.length} questions ready`}
        </span>
      </div>
      {preview.errors.length > 0 ? (
        <ul className="mt-4 max-h-56 list-inside list-disc space-y-1 overflow-auto text-sm text-rose-800">
          {preview.errors.map((error, index) => (
            <li key={`${index}-${error}`}>{error}</li>
          ))}
        </ul>
      ) : (
        <div className="mt-4 max-h-72 overflow-auto rounded-xl border bg-white">
          <table className="w-full min-w-[900px] text-left text-xs">
            <thead className="sticky top-0 bg-slate-100">
              <tr>
                <th className="p-3">#</th>
                <th className="p-3">Question</th>
                <th className="p-3">Options</th>
                <th className="p-3">Correct</th>
                <th className="p-3">Difficulty</th>
                <th className="p-3">Topic</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {preview.questions.map((question, index) => (
                <tr key={`${index}-${question.question}`}>
                  <td className="p-3">{index + 1}</td>
                  <td className="max-w-sm p-3">{question.question}</td>
                  <td className="max-w-sm space-y-1 p-3">
                    <div>A. {question.option_a}</div>
                    <div>B. {question.option_b}</div>
                    <div>C. {question.option_c}</div>
                    <div>D. {question.option_d}</div>
                  </td>
                  <td className="p-3">{question.correct_answer}</td>
                  <td className="p-3">{question.difficulty}</td>
                  <td className="p-3">{question.topic || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function DraftQuestionEditor({
  questions,
  currentQuestion,
  editingQuestion,
  setEditingQuestion,
  onSave,
  onDelete,
  busy,
}: {
  questions: Question[];
  currentQuestion: Question | null;
  editingQuestion: ImportedQuestion | null;
  setEditingQuestion: (question: ImportedQuestion | null) => void;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
  onDelete: (question: Question) => void;
  busy: boolean;
}) {
  return (
    <section className="mt-8 rounded-2xl border bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Draft questions</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Only unpublished draft questions can be edited or deleted.
          </p>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium">
          {questions.length} questions
        </span>
      </div>
      <div className="mt-4 max-h-72 space-y-2 overflow-auto">
        {questions.map((question) => (
          <button
            key={question.id}
            className={`flex w-full items-center justify-between gap-4 rounded-xl border p-3 text-left text-sm hover:bg-slate-50 ${currentQuestion?.id === question.id ? "border-primary bg-primary/5" : ""}`}
            onClick={() =>
              setEditingQuestion({
                question: question.question,
                option_a: question.option_a,
                option_b: question.option_b,
                option_c: question.option_c,
                option_d: question.option_d,
                correct_answer: question.correct_answer as ImportedQuestion["correct_answer"],
                difficulty: question.difficulty as ImportedQuestion["difficulty"],
                topic: question.topic ?? "",
              })
            }
          >
            <span className="line-clamp-2">
              <b className="mr-2">Q{question.question_number}.</b>
              {question.question}
            </span>
            <span className="shrink-0 text-muted-foreground">{question.difficulty}</span>
          </button>
        ))}
      </div>
      {currentQuestion && editingQuestion && (
        <form className="mt-6 space-y-4 border-t pt-6" onSubmit={onSave}>
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">Edit question {currentQuestion.question_number}</h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive"
              onClick={() => onDelete(currentQuestion)}
            >
              <Trash2 size={16} className="mr-2" />
              Delete
            </Button>
          </div>
          <div className="space-y-2">
            <Label>Question text</Label>
            <Textarea
              maxLength={4000}
              value={editingQuestion.question}
              onChange={(event) =>
                setEditingQuestion({ ...editingQuestion, question: event.target.value })
              }
              required
            />
          </div>
          {(["option_a", "option_b", "option_c", "option_d"] as const).map((field) => (
            <div key={field} className="space-y-2">
              <Label>Option {field.slice(-1).toUpperCase()}</Label>
              <Input
                maxLength={1000}
                value={editingQuestion[field]}
                onChange={(event) =>
                  setEditingQuestion({ ...editingQuestion, [field]: event.target.value })
                }
                required
              />
            </div>
          ))}
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label>Correct answer</Label>
              <select
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={editingQuestion.correct_answer}
                onChange={(event) =>
                  setEditingQuestion({
                    ...editingQuestion,
                    correct_answer: event.target.value as ImportedQuestion["correct_answer"],
                  })
                }
              >
                {["A", "B", "C", "D"].map((option) => (
                  <option key={option}>{option}</option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label>Difficulty</Label>
              <select
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={editingQuestion.difficulty}
                onChange={(event) =>
                  setEditingQuestion({
                    ...editingQuestion,
                    difficulty: event.target.value as ImportedQuestion["difficulty"],
                  })
                }
              >
                {["Easy", "Medium", "Hard"].map((difficulty) => (
                  <option key={difficulty}>{difficulty}</option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label>Topic</Label>
              <Input
                maxLength={160}
                value={editingQuestion.topic}
                onChange={(event) =>
                  setEditingQuestion({ ...editingQuestion, topic: event.target.value })
                }
              />
            </div>
          </div>
          <Button disabled={busy}>Save question</Button>
        </form>
      )}
    </section>
  );
}
