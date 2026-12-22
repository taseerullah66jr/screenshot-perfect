import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { requireRole } from "@/lib/role-guard";

type Role = Database["public"]["Enums"]["app_role"];
type AuthContext = {
  supabase: SupabaseClient<Database>;
  userId: string;
};

async function assertRole(
  supabase: AuthContext["supabase"],
  userId: string,
  role: Role,
): Promise<void> {
  await requireRole(role, async () => {
    const { data, error } = await supabase.rpc("has_role", {
      _user_id: userId,
      _role: role,
    });
    if (error) throw new Error(`Unable to verify ${role} access: ${error.message}`);
    return data;
  });
}

const protectedFn = () => createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]);
const adminFn = protectedFn();
const studentFn = protectedFn();

export const getPortalState = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const [adminRole, studentRole, profileResult, testResult] = await Promise.all([
      supabase.rpc("has_role", { _user_id: userId, _role: "admin" }),
      supabase.rpc("has_role", { _user_id: userId, _role: "student" }),
      supabase
        .from("profiles")
        .select("full_name,registration_number")
        .eq("id", userId)
        .maybeSingle(),
      supabase
        .from("tests")
        .select("id,title,course_name,duration_minutes,passing_marks,allow_reattempts")
        .eq("status", "published")
        .maybeSingle(),
    ]);
    if (adminRole.error || studentRole.error || profileResult.error || testResult.error) {
      throw new Error(
        adminRole.error?.message ??
          studentRole.error?.message ??
          profileResult.error?.message ??
          testResult.error?.message ??
          "Unable to load account details.",
      );
    }
    if (!adminRole.data && !studentRole.data)
      throw new Error("This account has no assigned application role.");
    let attemptsQuery = supabase
      .from("attempts")
      .select("id,test_id,status,expires_at,submitted_at,marks_obtained,percentage,passed")
      .eq("student_id", userId);
    if (testResult.data) attemptsQuery = attemptsQuery.eq("test_id", testResult.data.id);
    const latestAttempt = studentRole.data
      ? await attemptsQuery.order("created_at", { ascending: false }).limit(1).maybeSingle()
      : null;
    if (latestAttempt?.error) throw new Error(latestAttempt.error.message);
    return {
      userId,
      role: adminRole.data ? ("admin" as const) : ("student" as const),
      profile: profileResult.data,
      publishedTest: testResult.data,
      latestAttempt: latestAttempt?.data ?? null,
    };
  });

export const claimInitialAdmin = protectedFn().handler(async ({ context }) => {
  await assertRole(context.supabase, context.userId, "student");
  const { data, error } = await context.supabase.rpc("claim_initial_admin");
  if (error) throw new Error(error.message);
  return data;
});

const testIdInput = z.object({ testId: z.string().uuid() });
const attemptIdInput = z.object({ attemptId: z.string().uuid() });

export const startAttempt = studentFn
  .inputValidator(testIdInput)
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "student");
    const { data: result, error } = await context.supabase.rpc("start_attempt", {
      p_test_id: data.testId,
    });
    if (error) throw new Error(error.message);
    return result;
  });

export const getAttemptQuestion = studentFn
  .inputValidator(attemptIdInput)
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "student");
    const { data: result, error } = await context.supabase.rpc("get_attempt_question", {
      p_attempt_id: data.attemptId,
    });
    if (error) throw new Error(error.message);
    return result;
  });

export const confirmAnswer = studentFn
  .inputValidator(attemptIdInput.extend({ option: z.enum(["A", "B", "C", "D"]) }))
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "student");
    const { data: result, error } = await context.supabase.rpc("confirm_answer", {
      p_attempt_id: data.attemptId,
      p_displayed_option: data.option,
    });
    if (error) throw new Error(error.message);
    return result;
  });

export const skipQuestion = studentFn
  .inputValidator(attemptIdInput)
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "student");
    const { data: result, error } = await context.supabase.rpc("skip_question", {
      p_attempt_id: data.attemptId,
    });
    if (error) throw new Error(error.message);
    return result;
  });

export const submitAttempt = studentFn
  .inputValidator(attemptIdInput)
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "student");
    const { data: result, error } = await context.supabase.rpc("submit_attempt", {
      p_attempt_id: data.attemptId,
    });
    if (error) throw new Error(error.message);
    return result;
  });

export const getStudentResult = studentFn
  .inputValidator(attemptIdInput)
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "student");
    const { data: result, error } = await context.supabase
      .from("attempts")
      .select("id,status,submitted_at,marks_obtained,percentage,passed")
      .eq("id", data.attemptId)
      .eq("student_id", context.userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!result) throw new Error("Result not found.");
    if (result.status === "in_progress") throw new Error("This attempt has not been submitted.");
    return result;
  });

export const getAdminDashboard = adminFn.handler(async ({ context }) => {
  await assertRole(context.supabase, context.userId, "admin");
  const [stats, tests] = await Promise.all([
    context.supabase.rpc("admin_dashboard_stats"),
    context.supabase
      .from("tests")
      .select(
        "id,title,course_name,duration_minutes,passing_marks,status,allow_reattempts,published_at,created_at,questions(count)",
      )
      .order("created_at", { ascending: false }),
  ]);
  if (stats.error || tests.error) throw new Error(stats.error?.message ?? tests.error?.message);
  return { stats: stats.data, tests: tests.data };
});

export const getAdminResults = adminFn.handler(async ({ context }) => {
  await assertRole(context.supabase, context.userId, "admin");
  const { data, error } = await context.supabase
    .from("attempts")
    .select(
      "id,status,started_at,submitted_at,marks_obtained,percentage,passed,profiles(full_name,registration_number),tests(title,course_name)",
    )
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data;
});

const testMetadata = z.object({
  title: z.string().trim().min(2).max(180),
  course_name: z.string().trim().min(2).max(180),
  duration_minutes: z.number().int().min(1).max(600),
  passing_marks: z.number().int().min(0).max(50),
  allow_reattempts: z.boolean(),
  shuffle_questions: z.boolean(),
  shuffle_options: z.boolean(),
});
const importedQuestion = z.object({
  question: z.string().trim().min(1).max(4000),
  option_a: z.string().trim().min(1).max(1000),
  option_b: z.string().trim().min(1).max(1000),
  option_c: z.string().trim().min(1).max(1000),
  option_d: z.string().trim().min(1).max(1000),
  correct_answer: z.enum(["A", "B", "C", "D"]),
  difficulty: z.enum(["Easy", "Medium", "Hard"]),
  topic: z.string().trim().max(160),
});

export const createImportedTest = adminFn
  .inputValidator(
    z.object({
      test: testMetadata,
      questions: z.array(importedQuestion).length(50),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "admin");
    const { data: testId, error } = await context.supabase.rpc("create_imported_test", {
      p_test: data.test,
      p_questions: data.questions,
    });
    if (error) throw new Error(error.message);
    return testId;
  });

export const publishTest = adminFn
  .inputValidator(testIdInput)
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "admin");
    const { error } = await context.supabase.rpc("publish_test", { p_test_id: data.testId });
    if (error) throw new Error(error.message);
    return true;
  });

export const deleteDraftTest = adminFn
  .inputValidator(testIdInput)
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "admin");
    const { data: test, error: testError } = await context.supabase
      .from("tests")
      .select("status")
      .eq("id", data.testId)
      .maybeSingle();
    if (testError) throw new Error(testError.message);
    if (!test || test.status !== "draft") throw new Error("Only draft tests can be deleted.");
    const { count, error: attemptError } = await context.supabase
      .from("attempts")
      .select("id", { count: "exact", head: true })
      .eq("test_id", data.testId);
    if (attemptError) throw new Error(attemptError.message);
    if (count) throw new Error("A test with student attempts cannot be deleted.");
    const { error } = await context.supabase.from("tests").delete().eq("id", data.testId);
    if (error) throw new Error(error.message);
    return true;
  });

export const getDraftQuestions = adminFn
  .inputValidator(testIdInput)
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "admin");
    const { data: test, error: testError } = await context.supabase
      .from("tests")
      .select("status")
      .eq("id", data.testId)
      .maybeSingle();
    if (testError) throw new Error(testError.message);
    if (!test || test.status !== "draft")
      throw new Error("Questions are editable only while the test is a draft.");
    const { data: questions, error } = await context.supabase
      .from("questions")
      .select(
        "id,test_id,question_number,question,option_a,option_b,option_c,option_d,correct_answer,difficulty,topic",
      )
      .eq("test_id", data.testId)
      .order("question_number");
    if (error) throw new Error(error.message);
    return questions;
  });

const draftQuestionInput = z.object({
  testId: z.string().uuid(),
  questionId: z.string().uuid(),
  question: importedQuestion,
});

export const updateDraftQuestion = adminFn
  .inputValidator(draftQuestionInput)
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "admin");
    const { data: test, error: testError } = await context.supabase
      .from("tests")
      .select("status")
      .eq("id", data.testId)
      .maybeSingle();
    if (testError) throw new Error(testError.message);
    if (!test || test.status !== "draft")
      throw new Error("Only unpublished draft questions can be edited.");
    const { error } = await context.supabase
      .from("questions")
      .update(data.question)
      .eq("id", data.questionId)
      .eq("test_id", data.testId);
    if (error) throw new Error(error.message);
    return true;
  });

export const deleteDraftQuestion = adminFn
  .inputValidator(z.object({ testId: z.string().uuid(), questionId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    await assertRole(context.supabase, context.userId, "admin");
    const { data: test, error: testError } = await context.supabase
      .from("tests")
      .select("status")
      .eq("id", data.testId)
      .maybeSingle();
    if (testError) throw new Error(testError.message);
    if (!test || test.status !== "draft")
      throw new Error("Only unpublished draft questions can be deleted.");
    const { error } = await context.supabase
      .from("questions")
      .delete()
      .eq("id", data.questionId)
      .eq("test_id", data.testId);
    if (error) throw new Error(error.message);
    return true;
  });
