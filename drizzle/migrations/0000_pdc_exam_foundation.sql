create type public.app_role as enum ('admin', 'student');
create type public.test_status as enum ('draft', 'published', 'archived');
create type public.attempt_status as enum ('in_progress', 'submitted', 'expired');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null check (length(trim(full_name)) between 2 and 120),
  registration_number text not null unique check (length(trim(registration_number)) between 2 and 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.user_roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.app_role not null,
  created_at timestamptz not null default now(),
  primary key (user_id, role)
);

create function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$ select exists (select 1 from public.user_roles ur where ur.user_id = _user_id and ur.role = _role); $$;
revoke execute on function public.has_role(uuid, public.app_role) from public, anon;
grant execute on function public.has_role(uuid, public.app_role) to authenticated;

create function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, full_name, registration_number)
  values (
    new.id,
    trim(coalesce(new.raw_user_meta_data->>'full_name', '')),
    upper(trim(coalesce(new.raw_user_meta_data->>'registration_number', '')))
  );
  insert into public.user_roles (user_id, role) values (new.id, 'student');
  return new;
end;
$$;
create trigger on_auth_user_created_profile after insert on auth.users
for each row execute function public.handle_new_user();

create function public.claim_initial_admin()
returns boolean language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_user_count bigint;
begin
  if v_uid is null then raise exception 'Sign in is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('pdc_initial_admin', 0));
  select count(*) into v_user_count from public.profiles;
  if v_user_count <> 1 or not exists (select 1 from public.profiles where id = v_uid)
     or exists (select 1 from public.user_roles where role = 'admin') then
    raise exception 'Initial admin setup is no longer available';
  end if;
  delete from public.user_roles where user_id = v_uid and role = 'student';
  insert into public.user_roles (user_id, role) values (v_uid, 'admin');
  return true;
end;
$$;
grant execute on function public.claim_initial_admin() to authenticated;

create table public.tests (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) between 2 and 180),
  course_name text not null check (length(trim(course_name)) between 2 and 180),
  duration_minutes integer not null check (duration_minutes between 1 and 600),
  passing_marks integer not null default 25 check (passing_marks between 0 and 50),
  shuffle_questions boolean not null default true,
  shuffle_options boolean not null default true,
  allow_reattempts boolean not null default false,
  status public.test_status not null default 'draft',
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  published_at timestamptz
);
create unique index one_published_test_at_a_time on public.tests ((status)) where status = 'published';

create table public.questions (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references public.tests(id) on delete cascade,
  question_number integer not null check (question_number between 1 and 50),
  question text not null check (length(trim(question)) between 1 and 4000),
  option_a text not null check (length(trim(option_a)) between 1 and 1000),
  option_b text not null check (length(trim(option_b)) between 1 and 1000),
  option_c text not null check (length(trim(option_c)) between 1 and 1000),
  option_d text not null check (length(trim(option_d)) between 1 and 1000),
  correct_answer char(1) not null check (correct_answer in ('A','B','C','D')),
  difficulty text not null check (difficulty in ('Easy','Medium','Hard')),
  topic text check (topic is null or length(topic) <= 160),
  created_at timestamptz not null default now(),
  unique (test_id, question_number)
);
create index questions_test_id_idx on public.questions(test_id);

create table public.attempts (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references public.tests(id),
  student_id uuid not null references public.profiles(id),
  status public.attempt_status not null default 'in_progress',
  question_order uuid[] not null,
  option_mappings jsonb not null default '{}'::jsonb,
  current_question_index integer not null default 0 check (current_question_index between 0 and 50),
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  submitted_at timestamptz,
  marks_obtained integer check (marks_obtained between 0 and 50),
  percentage numeric(5,2) check (percentage between 0 and 100),
  passed boolean,
  created_at timestamptz not null default now()
);
create index attempts_student_test_idx on public.attempts(student_id, test_id, created_at desc);
create index attempts_test_status_idx on public.attempts(test_id, status, submitted_at desc);

create table public.attempt_answers (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references public.attempts(id) on delete cascade,
  question_id uuid not null references public.questions(id),
  selected_option char(1) not null check (selected_option in ('A','B','C','D')),
  confirmed_at timestamptz not null default now(),
  unique (attempt_id, question_id)
);
create index attempt_answers_attempt_idx on public.attempt_answers(attempt_id);

create function public.block_confirmed_answer_mutation()
returns trigger language plpgsql set search_path = public, pg_temp
as $$ begin raise exception 'Confirmed answers cannot be changed or deleted'; end; $$;
create trigger immutable_confirmed_answers before update or delete on public.attempt_answers
for each row execute function public.block_confirmed_answer_mutation();

create function public.create_imported_test(p_test jsonb, p_questions jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_uid uuid := auth.uid(); v_test_id uuid;
begin
  if v_uid is null or not public.has_role(v_uid, 'admin') then raise exception 'Administrator access required'; end if;
  if jsonb_typeof(p_questions) <> 'array' or jsonb_array_length(p_questions) <> 50 then raise exception 'Exactly 50 questions are required'; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_questions) as q(question text, option_a text, option_b text, option_c text, option_d text, correct_answer text, difficulty text, topic text)
    where nullif(trim(q.question), '') is null or nullif(trim(q.option_a), '') is null or nullif(trim(q.option_b), '') is null or nullif(trim(q.option_c), '') is null or nullif(trim(q.option_d), '') is null
      or q.correct_answer not in ('A','B','C','D') or q.difficulty not in ('Easy','Medium','Hard')
  ) then raise exception 'Question data failed validation'; end if;
  insert into public.tests (title, course_name, duration_minutes, passing_marks, shuffle_questions, shuffle_options, allow_reattempts, status, created_by)
  values (trim(p_test->>'title'), trim(p_test->>'course_name'), (p_test->>'duration_minutes')::integer,
    coalesce((p_test->>'passing_marks')::integer,25), coalesce((p_test->>'shuffle_questions')::boolean,true),
    coalesce((p_test->>'shuffle_options')::boolean,true), coalesce((p_test->>'allow_reattempts')::boolean,false), 'draft', v_uid)
  returning id into v_test_id;
  insert into public.questions (test_id, question_number, question, option_a, option_b, option_c, option_d, correct_answer, difficulty, topic)
  select v_test_id, q.ordinality::integer, trim(q.question), trim(q.option_a), trim(q.option_b), trim(q.option_c), trim(q.option_d), q.correct_answer, q.difficulty, nullif(trim(q.topic), '')
  from jsonb_to_recordset(p_questions) with ordinality as q(question text, option_a text, option_b text, option_c text, option_d text, correct_answer text, difficulty text, topic text, ordinality bigint);
  return v_test_id;
end;
$$;
grant execute on function public.create_imported_test(jsonb,jsonb) to authenticated;

create function public.publish_test(p_test_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.has_role(auth.uid(), 'admin') then raise exception 'Administrator access required'; end if;
  if (select count(*) from public.questions where test_id = p_test_id) <> 50 then raise exception 'A published test must contain exactly 50 questions'; end if;
  update public.tests set status = 'published', published_at = now() where id = p_test_id and status = 'draft';
  if not found then raise exception 'Draft test not found'; end if;
end;
$$;
grant execute on function public.publish_test(uuid) to authenticated;

create function public.start_attempt(p_test_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_uid uuid := auth.uid(); v_test public.tests%rowtype; v_attempt public.attempts%rowtype; v_ids uuid[]; v_maps jsonb := '{}'::jsonb; v_qid uuid; v_map jsonb; v_option text; v_attempt_id uuid;
begin
  if v_uid is null or not exists (select 1 from public.user_roles where user_id=v_uid and role='student') then raise exception 'Student sign-in is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_test_id::text,0));
  select * into v_test from public.tests where id=p_test_id and status='published';
  if not found then raise exception 'No published test is available'; end if;
  select * into v_attempt from public.attempts where student_id=v_uid and test_id=p_test_id and status='in_progress' order by created_at desc limit 1;
  if found then return jsonb_build_object('attempt_id',v_attempt.id,'status',v_attempt.status,'expires_at',v_attempt.expires_at,'resumed',true); end if;
  if not v_test.allow_reattempts then
    select * into v_attempt from public.attempts where student_id=v_uid and test_id=p_test_id order by created_at desc limit 1;
    if found then return jsonb_build_object('attempt_id',v_attempt.id,'status',v_attempt.status,'marks_obtained',v_attempt.marks_obtained,'percentage',v_attempt.percentage,'passed',v_attempt.passed,'submitted_at',v_attempt.submitted_at,'resumed',false); end if;
  end if;
  select array_agg(id order by case when v_test.shuffle_questions then gen_random_uuid() end, question_number) into v_ids from public.questions where test_id=p_test_id;
  if coalesce(array_length(v_ids,1),0) <> 50 then raise exception 'The published test is not ready'; end if;
  foreach v_qid in array v_ids loop
    v_map := '{}'::jsonb;
    if v_test.shuffle_options then
      for v_option in select x from unnest(array['A','B','C','D']) as x order by gen_random_uuid() loop
        v_map := v_map || jsonb_build_object(chr(65 + (select count(*) from jsonb_object_keys(v_map))), v_option);
      end loop;
    else
      v_map := '{"A":"A","B":"B","C":"C","D":"D"}'::jsonb;
    end if;
    v_maps := jsonb_set(v_maps,array[v_qid::text],v_map,true);
  end loop;
  insert into public.attempts(test_id,student_id,question_order,option_mappings,expires_at)
  values(p_test_id,v_uid,v_ids,v_maps,now()+make_interval(mins=>v_test.duration_minutes)) returning id into v_attempt_id;
  return jsonb_build_object('attempt_id',v_attempt_id,'status','in_progress','expires_at',now()+make_interval(mins=>v_test.duration_minutes),'resumed',false);
end;
$$;
grant execute on function public.start_attempt(uuid) to authenticated;

create function public.get_attempt_question(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_attempt public.attempts%rowtype; v_qid uuid; v_q public.questions%rowtype; v_map jsonb; v_options jsonb; v_choice text; v_answered integer;
begin
  select * into v_attempt from public.attempts where id=p_attempt_id and student_id=auth.uid();
  if not found then raise exception 'Attempt not found'; end if;
  select count(*) into v_answered from public.attempt_answers where attempt_id=p_attempt_id;
  if v_attempt.status <> 'in_progress' or v_attempt.expires_at <= now() or v_attempt.current_question_index >= coalesce(array_length(v_attempt.question_order,1),0) then
    return jsonb_build_object('status',v_attempt.status,'expires_at',v_attempt.expires_at,'current_question_index',v_attempt.current_question_index,'answered_count',v_answered,'total_questions',50);
  end if;
  v_qid := v_attempt.question_order[v_attempt.current_question_index+1];
  select * into v_q from public.questions where id=v_qid;
  v_map := v_attempt.option_mappings->v_qid::text;
  v_options := '{}'::jsonb;
  foreach v_choice in array array['A','B','C','D'] loop
    v_options := v_options || jsonb_build_object(v_choice, case v_map->>v_choice when 'A' then v_q.option_a when 'B' then v_q.option_b when 'C' then v_q.option_c when 'D' then v_q.option_d end);
  end loop;
  return jsonb_build_object('status',v_attempt.status,'expires_at',v_attempt.expires_at,'current_question_index',v_attempt.current_question_index,'answered_count',v_answered,'total_questions',50,'question_id',v_q.id,'question',v_q.question,'options',v_options);
end;
$$;
grant execute on function public.get_attempt_question(uuid) to authenticated;

create function public.confirm_answer(p_attempt_id uuid, p_displayed_option text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_attempt public.attempts%rowtype; v_qid uuid; v_original text; v_answered integer;
begin
  if p_displayed_option not in ('A','B','C','D') then raise exception 'Choose one of the listed options'; end if;
  select * into v_attempt from public.attempts where id=p_attempt_id and student_id=auth.uid() for update;
  if not found then raise exception 'Attempt not found'; end if;
  if v_attempt.status <> 'in_progress' or v_attempt.expires_at <= now() then raise exception 'The attempt has expired'; end if;
  if v_attempt.current_question_index >= 50 then raise exception 'No questions remain'; end if;
  v_qid := v_attempt.question_order[v_attempt.current_question_index+1];
  v_original := v_attempt.option_mappings->v_qid::text->>p_displayed_option;
  insert into public.attempt_answers(attempt_id,question_id,selected_option) values(p_attempt_id,v_qid,v_original);
  update public.attempts set current_question_index=current_question_index+1 where id=p_attempt_id;
  select count(*) into v_answered from public.attempt_answers where attempt_id=p_attempt_id;
  return jsonb_build_object('current_question_index',v_attempt.current_question_index+1,'answered_count',v_answered,'total_questions',50);
end;
$$;
grant execute on function public.confirm_answer(uuid,text) to authenticated;

create function public.skip_question(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_attempt public.attempts%rowtype; v_answered integer;
begin
  select * into v_attempt from public.attempts where id=p_attempt_id and student_id=auth.uid() for update;
  if not found then raise exception 'Attempt not found'; end if;
  if v_attempt.status <> 'in_progress' or v_attempt.expires_at <= now() then raise exception 'The attempt has expired'; end if;
  if v_attempt.current_question_index >= 50 then raise exception 'No questions remain'; end if;
  update public.attempts set current_question_index=current_question_index+1 where id=p_attempt_id;
  select count(*) into v_answered from public.attempt_answers where attempt_id=p_attempt_id;
  return jsonb_build_object('current_question_index',v_attempt.current_question_index+1,'answered_count',v_answered,'total_questions',50);
end;
$$;
grant execute on function public.skip_question(uuid) to authenticated;

create function public.finalize_attempt_internal(p_attempt_id uuid, p_expired boolean default false)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_attempt public.attempts%rowtype; v_passing integer; v_marks integer;
begin
  select * into v_attempt from public.attempts where id=p_attempt_id for update;
  if not found or v_attempt.status <> 'in_progress' then return; end if;
  select passing_marks into v_passing from public.tests where id=v_attempt.test_id;
  select count(*) into v_marks from public.attempt_answers aa join public.questions q on q.id=aa.question_id where aa.attempt_id=p_attempt_id and aa.selected_option=q.correct_answer;
  update public.attempts set status=case when p_expired then 'expired'::public.attempt_status else 'submitted'::public.attempt_status end,
    submitted_at=now(), marks_obtained=v_marks, percentage=round(v_marks::numeric*2,2), passed=(v_marks >= v_passing)
  where id=p_attempt_id;
end;
$$;
revoke execute on function public.finalize_attempt_internal(uuid,boolean) from public, anon, authenticated;

create function public.submit_attempt(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_attempt public.attempts%rowtype;
begin
  select * into v_attempt from public.attempts where id=p_attempt_id and student_id=auth.uid() for update;
  if not found then raise exception 'Attempt not found'; end if;
  perform public.finalize_attempt_internal(p_attempt_id, v_attempt.expires_at <= now());
  select * into v_attempt from public.attempts where id=p_attempt_id;
  return jsonb_build_object('status',v_attempt.status,'marks_obtained',v_attempt.marks_obtained,'total_marks',50,'percentage',v_attempt.percentage,'passed',v_attempt.passed,'submitted_at',v_attempt.submitted_at);
end;
$$;
grant execute on function public.submit_attempt(uuid) to authenticated;

create function public.admin_dashboard_stats()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_result jsonb;
begin
  if auth.uid() is null or not public.has_role(auth.uid(),'admin') then raise exception 'Administrator access required'; end if;
  select jsonb_build_object(
    'total_students',(select count(*) from public.profiles p where public.has_role(p.id,'student')),
    'students_started',(select count(distinct student_id) from public.attempts),
    'students_submitted',(select count(distinct student_id) from public.attempts where status in ('submitted','expired')),
    'students_passed',(select count(distinct student_id) from public.attempts where status in ('submitted','expired') and passed),
    'students_failed',(select count(distinct student_id) from public.attempts where status in ('submitted','expired') and not passed),
    'students_attempting',(select count(distinct student_id) from public.attempts where status='in_progress' and expires_at>now()),
    'average_marks',(select round(avg(marks_obtained),1) from public.attempts where status in ('submitted','expired')),
    'highest_marks',(select max(marks_obtained) from public.attempts where status in ('submitted','expired')),
    'lowest_marks',(select min(marks_obtained) from public.attempts where status in ('submitted','expired')),
    'pass_percentage',(select round(100.0*count(*) filter(where passed)/nullif(count(*),0),1) from public.attempts where status in ('submitted','expired'))
  ) into v_result;
  return v_result;
end;
$$;
grant execute on function public.admin_dashboard_stats() to authenticated;

alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.tests enable row level security;
alter table public.questions enable row level security;
alter table public.attempts enable row level security;
alter table public.attempt_answers enable row level security;

create policy profiles_read_self_or_admin on public.profiles for select to authenticated using (id=(select auth.uid()) or (select public.has_role((select auth.uid()),'admin')));
create policy roles_read_self_or_admin on public.user_roles for select to authenticated using (user_id=(select auth.uid()) or (select public.has_role((select auth.uid()),'admin')));
create policy tests_read_published_or_admin on public.tests for select to authenticated using (status='published' or (select public.has_role((select auth.uid()),'admin')));
create policy tests_admin_insert on public.tests for insert to authenticated with check ((select public.has_role((select auth.uid()),'admin')) and created_by=(select auth.uid()));
create policy tests_admin_update on public.tests for update to authenticated using ((select public.has_role((select auth.uid()),'admin'))) with check ((select public.has_role((select auth.uid()),'admin')));
create policy tests_admin_delete on public.tests for delete to authenticated using ((select public.has_role((select auth.uid()),'admin')));
create policy questions_admin_all on public.questions for all to authenticated using ((select public.has_role((select auth.uid()),'admin'))) with check ((select public.has_role((select auth.uid()),'admin')));
create policy attempts_read_self_or_admin on public.attempts for select to authenticated using (student_id=(select auth.uid()) or (select public.has_role((select auth.uid()),'admin')));
create policy answers_read_after_submission_or_admin on public.attempt_answers for select to authenticated using (
  (select public.has_role((select auth.uid()),'admin')) or
  (exists (select 1 from public.attempts a where a.id=attempt_id and a.student_id=(select auth.uid()) and a.status in ('submitted','expired')))
);

grant select on public.profiles, public.user_roles, public.tests, public.attempts, public.attempt_answers to authenticated;
grant insert, update, delete on public.tests, public.questions to authenticated;
grant usage on type public.app_role, public.test_status, public.attempt_status to authenticated;

DO $$ begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='attempts') then
    alter publication supabase_realtime add table public.attempts;
  end if;
end $$;