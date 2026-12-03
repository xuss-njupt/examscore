create or replace function examscore.manage_class(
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
    when 'reset-student-password' then
      if not (input ? 'hash') then
        perform examscore.fail('invalid', '请确认密码重置。');
      end if;
      update examscore.students s
      set password_hash = input->>'hash'
      where s.id = input->>'id' and exists (
        select 1 from examscore.members m where m.class_id = class_key and m.student_id = s.id
      );
      if not found then
        perform examscore.fail('missing', '该学生不在本班名单中。');
      end if;
      delete from examscore.sessions where student_id = input->>'id';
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

create or replace function examscore.dispatch(public_gateway boolean, p_action text, p_session text, p_input jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  account_id text := p_input->>'id';
  account_role text := p_input->>'role';
  login_hash text;
  setup_needed boolean;
  session examscore.sessions%rowtype;
begin
  if p_action in ('login-probe', 'register', 'activate', 'web-register', 'web-activate') then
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

  if p_action in ('register', 'web-register') then
    insert into examscore.teachers (id, password_hash) values (account_id, p_input->>'hash')
    on conflict (id) do nothing;
    if not found then
      return jsonb_build_object('error', 'conflict', 'message', '该工号已注册，请直接登录。');
    end if;
    return examscore.issue_session(p_session, account_id, null);
  end if;

  if p_action in ('activate', 'web-activate') then
    update examscore.students s set password_hash = p_input->>'hash'
    where s.id = account_id and s.name = p_input->>'name' and s.password_hash is null
      and exists (select 1 from examscore.members m where m.student_id = s.id);
    if not found then
      return jsonb_build_object('error', 'invalid', '请核对学号和姓名。已设置过密码的学生可直接登录。');
    end if;
    return examscore.issue_session(p_session, null, account_id);
  end if;

  if p_action = 'login-issue' then
    -- Synchronize with a password reset between verification and session creation.
    if account_role = 'teacher' then
      select t.password_hash into login_hash from examscore.teachers t where t.id = account_id for share;
    else
      select s.password_hash into login_hash from examscore.students s where s.id = account_id for share;
    end if;
    if login_hash is null or (
      p_input ? 'verified_hash' and login_hash is distinct from (p_input->>'verified_hash')
    ) then
      return jsonb_build_object('error', 'auth', '账户或密码不正确。');
    end if;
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

