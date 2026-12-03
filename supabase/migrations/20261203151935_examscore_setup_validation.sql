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
      return jsonb_build_object('error', 'invalid', 'message', '请核对学号和姓名。已设置过密码的学生可直接登录。');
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

