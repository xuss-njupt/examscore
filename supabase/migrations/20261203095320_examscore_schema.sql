create extension if not exists pgcrypto with schema extensions;
create schema examscore;
revoke all on schema examscore from public, anon, authenticated;
grant usage on schema examscore to service_role;

create table examscore.gateway (
  enabled boolean primary key default true check (enabled),
  digest bytea not null check (octet_length(digest) = 32)
);

create table examscore.teachers (
  id text primary key check (id ~ '^20[0-9]{6}$'),
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table examscore.students (
  id text primary key check (id ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
  name text not null check (length(name) between 1 and 60),
  password_hash text,
  created_at timestamptz not null default now()
);

create table examscore.classes (
  id uuid primary key default gen_random_uuid(),
  teacher_id text not null references examscore.teachers on delete cascade,
  title text not null check (length(title) between 1 and 80),
  course text not null default '' check (length(course) <= 80),
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
create index examscore_classes_teacher on examscore.classes (teacher_id);

create table examscore.members (
  class_id uuid not null references examscore.classes on delete cascade,
  student_id text not null references examscore.students,
  primary key (class_id, student_id)
);
create index examscore_members_student on examscore.members (student_id);

create table examscore.assessments (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references examscore.classes on delete cascade,
  title text not null check (length(title) between 1 and 80),
  held_on date,
  maximum numeric(7,2) not null check (maximum > 0 and maximum <= 10000),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (class_id, id)
);

create table examscore.grades (
  assessment_id uuid not null,
  class_id uuid not null,
  student_id text not null,
  score numeric(7,2) not null check (score between 0 and 10000),
  primary key (assessment_id, student_id),
  foreign key (class_id, assessment_id) references examscore.assessments (class_id, id) on delete cascade,
  foreign key (class_id, student_id) references examscore.members (class_id, student_id) on delete cascade
);
create index examscore_grades_student on examscore.grades (student_id);
create index examscore_grades_member on examscore.grades (class_id, student_id);

create table examscore.sessions (
  digest bytea primary key check (octet_length(digest) = 32),
  teacher_id text references examscore.teachers on delete cascade,
  student_id text references examscore.students on delete cascade,
  expires_at timestamptz not null default (now() + interval '12 hours'),
  check (num_nonnulls(teacher_id, student_id) = 1)
);
create index examscore_sessions_teacher on examscore.sessions (teacher_id);
create index examscore_sessions_student on examscore.sessions (student_id);
create index examscore_sessions_expiry on examscore.sessions (expires_at);

create table examscore.login_attempts (
  account text not null,
  bucket bigint not null,
  attempts integer not null,
  primary key (account, bucket)
);
create index examscore_attempts_bucket on examscore.login_attempts (bucket);

alter table examscore.gateway enable row level security;
alter table examscore.teachers enable row level security;
alter table examscore.students enable row level security;
alter table examscore.classes enable row level security;
alter table examscore.members enable row level security;
alter table examscore.assessments enable row level security;
alter table examscore.grades enable row level security;
alter table examscore.sessions enable row level security;
alter table examscore.login_attempts enable row level security;

revoke all on all tables in schema examscore from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema examscore to service_role;

create function examscore.fail(code text, message_text text)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = message_text, detail = code;
end;
$$;

create function examscore.count_attempt(account_key text)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare
  window_id bigint := floor(extract(epoch from now()) / 600);
  updated integer;
begin
  delete from examscore.login_attempts where bucket < window_id - 1;
  insert into examscore.login_attempts as a (account, bucket, attempts)
  values (account_key, window_id, 1)
  on conflict (account, bucket) do update set attempts = a.attempts + 1
  returning attempts into updated;
  return updated <= 10;
end;
$$;

create function examscore.issue_session(token text, teacher text, student text)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
  delete from examscore.sessions where expires_at <= now();
  insert into examscore.sessions (digest, teacher_id, student_id)
  values (extensions.digest(token, 'sha256'), teacher, student);
  if teacher is not null then
    return jsonb_build_object('user', jsonb_build_object('role', 'teacher', 'id', teacher));
  end if;
  return (
    select jsonb_build_object('user', jsonb_build_object('role', 'student', 'id', s.id, 'name', s.name))
    from examscore.students s where s.id = student
  );
end;
$$;

create function examscore.manage_class(
  teacher text, action text, input jsonb
) returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  target_class examscore.classes%rowtype;
  target_exam examscore.assessments%rowtype;
  account examscore.students%rowtype;
  person_id text;
  class_key uuid;
  exam_key uuid;
  submitted_max numeric;
  recorded_score numeric;
  entry jsonb;
  index_label text;
  added integer := 0;
  previous integer := 0;
  kept integer := 0;
  saved integer := 0;
begin
  if action = 'classes' then
    return jsonb_build_object('classes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'title', c.title, 'course', c.course, 'archived', c.archived,
        'member_count', (select count(*) from examscore.members m where m.class_id = c.id)
      ) order by c.archived, c.created_at desc, c.id)
      from examscore.classes c where c.teacher_id = teacher
    ), '[]'::jsonb));
  end if;

  if action = 'create-class' then
    insert into examscore.classes (teacher_id, title, course)
    values (teacher, input->>'title', input->>'course') returning id into class_key;
    return jsonb_build_object('id', class_key);
  end if;

  class_key := (input->>'class_id')::uuid;
  if action = 'class-detail' then
    select * into target_class from examscore.classes c where c.id = class_key and c.teacher_id = teacher;
  else
    select * into target_class from examscore.classes c where c.id = class_key and c.teacher_id = teacher for update;
  end if;
  if not found then
    perform examscore.fail('missing', '班级不存在或无权访问。');
  end if;

  if action = 'class-detail' then
    return jsonb_build_object(
      'students', coalesce((
        select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'active', s.password_hash is not null) order by s.id)
        from examscore.members m join examscore.students s on s.id = m.student_id
        where m.class_id = class_key
      ), '[]'::jsonb),
      'assessments', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', a.id, 'title', a.title, 'held_on', a.held_on, 'maximum', a.maximum, 'published_at', a.published_at,
          'scores', coalesce((select jsonb_object_agg(g.student_id, g.score) from examscore.grades g where g.assessment_id = a.id), '{}'::jsonb)
        ) order by a.held_on desc nulls last, a.created_at desc, a.id)
        from examscore.assessments a where a.class_id = class_key
      ), '[]'::jsonb)
    );
  end if;

  if action = 'archive-class' then
    update examscore.classes set archived = (input->>'archived')::boolean where id = class_key;
    return jsonb_build_object('ok', true);
  end if;
  if target_class.archived then
    perform examscore.fail('conflict', '请先恢复班级再编辑。');
  end if;

  case action
    when 'update-class' then
      update examscore.classes set title = input->>'title', course = input->>'course' where id = class_key;
      return jsonb_build_object('ok', true);
    when 'import-members' then
      -- A stable lock order avoids deadlocks when classes import overlapping students.
      for entry in select value from jsonb_array_elements(input->'rows') order by value->>'id' loop
        person_id := entry->>'id';
        index_label := '第 ' || (entry->>'line') || ' 行';
        insert into examscore.students (id, name, password_hash)
        values (person_id, entry->>'name', entry->>'hash')
        on conflict (id) do nothing;
        if not found then
          select * into account from examscore.students s where s.id = person_id;
          if account.name is distinct from entry->>'name' then
            perform examscore.fail('invalid', index_label || '学号和姓名与已有登记不一致。');
          end if;
          if entry->>'hash' is not null then
            kept := kept + 1;
          end if;
        end if;

        insert into examscore.members (class_id, student_id) values (class_key, person_id)
        on conflict do nothing;
        if found then
          added := added + 1;
        else
          previous := previous + 1;
        end if;
      end loop;
      return jsonb_build_object('added', added, 'existing', previous, 'kept_passwords', kept);
    when 'remove-member' then
      delete from examscore.members where class_id = class_key and student_id = input->>'id';
      return jsonb_build_object('ok', true);
    else
      null;
  end case;

  exam_key := (input->>'assessment_id')::uuid;
  if action = 'save-assessment' and exam_key is null then
    insert into examscore.assessments (class_id, title, held_on, maximum)
    values (class_key, input->>'title', (input->>'held_on')::date, (input->>'maximum')::numeric)
    returning id into exam_key;
    return jsonb_build_object('id', exam_key);
  end if;

  select * into target_exam from examscore.assessments a where a.id = exam_key and a.class_id = class_key;
  if not found then
    perform examscore.fail('missing', '考试不存在或无权访问。');
  end if;
  case action
    when 'save-assessment' then
      submitted_max := (input->>'maximum')::numeric;
      if exists (select 1 from examscore.grades g where g.assessment_id = exam_key and g.score > submitted_max) then
        perform examscore.fail('conflict', '满分不能低于已经录入的分数。');
      end if;
      update examscore.assessments set title = input->>'title', held_on = (input->>'held_on')::date, maximum = submitted_max
      where id = exam_key;
      return jsonb_build_object('id', exam_key);
    when 'save-scores' then
      for entry in select value from jsonb_array_elements(input->'rows') loop
        person_id := entry->>'id';
        recorded_score := (entry->>'score')::numeric;
        index_label := '第 ' || (entry->>'line') || ' 行';
        if not exists (select 1 from examscore.members m where m.class_id = class_key and m.student_id = person_id) then
          perform examscore.fail('invalid', index_label || '的学号不在本班名单中。');
        end if;
        if recorded_score > target_exam.maximum then
          perform examscore.fail('invalid', index_label || '的分数超过本次考试满分。');
        end if;
        if recorded_score is null then
          delete from examscore.grades where assessment_id = exam_key and student_id = person_id;
        else
          insert into examscore.grades (class_id, assessment_id, student_id, score)
          values (class_key, exam_key, person_id, recorded_score)
          on conflict (assessment_id, student_id) do update set score = excluded.score;
        end if;
        saved := saved + 1;
      end loop;
      return jsonb_build_object('saved', saved);
    when 'publish-assessment' then
      if (input->>'published')::boolean then
        if not exists (select 1 from examscore.grades g where g.assessment_id = exam_key) then
          perform examscore.fail('conflict', '请先录入分数再发布。');
        end if;
        update examscore.assessments set published_at = coalesce(published_at, now()) where id = exam_key;
      else
        update examscore.assessments set published_at = null where id = exam_key;
      end if;
      return jsonb_build_object('ok', true);
    else
      perform examscore.fail('missing', '操作不存在。');
  end case;
  return '{}'::jsonb;
end;
$$;

create function public.examscore_api(p_gateway text, p_action text, p_session text, p_input jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  account_id text := p_input->>'id';
  account_role text := p_input->>'role';
  login_hash text;
  setup_needed boolean;
  session examscore.sessions%rowtype;
begin
  if p_gateway is null or not exists (
    select 1 from examscore.gateway g where g.enabled and g.digest = extensions.digest(p_gateway, 'sha256')
  ) then
    return jsonb_build_object('error', 'unauthorized', 'message', '服务未授权。');
  end if;

  if p_action in ('login-probe', 'register', 'activate') then
    if not examscore.count_attempt(p_action || ':' || account_role || ':' || account_id) then
      return jsonb_build_object('error', 'rate', 'message', '尝试次数过多，请稍后重试。');
    end if;
  end if;

  if p_action = 'login-probe' then
    if account_role = 'teacher' then
      select t.password_hash into login_hash from examscore.teachers t where t.id = account_id;
    else
      select s.password_hash, s.password_hash is null and exists(
        select 1 from examscore.members m where m.student_id = s.id
      ) into login_hash, setup_needed from examscore.students s where s.id = account_id;
    end if;
    return jsonb_build_object('hash', login_hash, 'needs_setup', coalesce(setup_needed, false));
  end if;

  if p_action = 'register' then
    insert into examscore.teachers (id, password_hash) values (account_id, p_input->>'hash')
    on conflict (id) do nothing;
    if not found then
      return jsonb_build_object('error', 'conflict', 'message', '该工号已注册，请直接登录。');
    end if;
    return examscore.issue_session(p_session, account_id, null);
  end if;

  if p_action = 'activate' then
    update examscore.students s set password_hash = p_input->>'hash'
    where s.id = account_id and s.name = p_input->>'name' and s.password_hash is null
      and exists (select 1 from examscore.members m where m.student_id = s.id);
    if not found then
      return jsonb_build_object('error', 'invalid', 'message', '无法设置密码。请核对名单中的学号和姓名，已有密码的学生请直接登录。');
    end if;
    return examscore.issue_session(p_session, null, account_id);
  end if;

  if p_action = 'login-issue' then
    if account_role = 'teacher' then
      return examscore.issue_session(p_session, account_id, null);
    end if;
    return examscore.issue_session(p_session, null, account_id);
  end if;

  if p_action = 'logout' then
    delete from examscore.sessions where digest = extensions.digest(p_session, 'sha256');
    return jsonb_build_object('ok', true);
  end if;

  select * into session from examscore.sessions s
  where s.digest = extensions.digest(p_session, 'sha256') and s.expires_at > now();
  if not found then
    if p_action = 'session' then
      return jsonb_build_object('user', null);
    end if;
    return jsonb_build_object('error', 'auth', 'message', '请重新登录。');
  end if;
  if p_action = 'session' then
    return jsonb_build_object('user', coalesce(
      (select jsonb_build_object('role', 'student', 'id', s.id, 'name', s.name) from examscore.students s where s.id = session.student_id),
      jsonb_build_object('role', 'teacher', 'id', session.teacher_id)
    ));
  end if;

  if p_action = 'results' then
    if session.student_id is null then
      return jsonb_build_object('error', 'forbidden', 'message', '请使用学生账户。');
    end if;
    return jsonb_build_object('results', coalesce((
      select jsonb_agg(jsonb_build_object(
        'assessment_id', a.id, 'title', a.title, 'held_on', a.held_on, 'maximum', a.maximum,
        'score', g.score, 'class_id', c.id, 'class_title', c.title, 'course', c.course
      ) order by a.held_on desc nulls last, a.published_at desc, a.id)
      from examscore.grades g
      join examscore.assessments a on a.id = g.assessment_id and a.class_id = g.class_id
      join examscore.classes c on c.id = g.class_id
      where g.student_id = session.student_id and a.published_at is not null
    ), '[]'::jsonb));
  end if;

  if session.teacher_id is null then
    return jsonb_build_object('error', 'forbidden', 'message', '请使用教师账户。');
  end if;
  return examscore.manage_class(session.teacher_id, p_action, p_input);
end;
$$;

revoke execute on all functions in schema examscore from public, anon, authenticated;
grant execute on all functions in schema examscore to service_role;
revoke execute on function public.examscore_api(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.examscore_api(text, text, text, jsonb) to service_role;
