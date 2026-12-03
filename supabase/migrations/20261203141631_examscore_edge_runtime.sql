create function examscore.dispatch(public_gateway boolean, p_action text, p_session text, p_input jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  account_id text := p_input->>'id';
  account_role text := p_input->>'role';
  login_hash text;
  setup_needed boolean;
  session examscore.sessions%rowtype;
  handoff examscore.web_handoffs%rowtype;
  invite_digest bytea;
begin
  if public_gateway and p_action in ('register', 'activate', 'issue-teacher-invite') then
    return jsonb_build_object('error', 'forbidden', 'message', '请通过正式入口操作。');
  end if;

  if p_action = 'issue-teacher-invite' then
    if coalesce(p_input->>'digest', '') !~ '^[a-f0-9]{64}$' then
      perform examscore.fail('invalid', '邀请码无效。');
    end if;
    delete from examscore.teacher_invites where expires_at <= now();
    insert into examscore.teacher_invites (digest, teacher_id)
    values (decode(p_input->>'digest', 'hex'), account_id);
    return jsonb_build_object('ok', true);
  end if;

  if p_action = 'web-handoff' then
    if coalesce(p_input->>'code', '') !~ '^[a-f0-9]{64}$' or coalesce(p_input->>'challenge', '') !~ '^[a-f0-9]{64}$' then
      perform examscore.fail('invalid', '登录请求已失效。');
    end if;
    delete from examscore.sessions
    where digest = extensions.digest(p_session, 'sha256') and expires_at > now()
    returning * into session;
    if not found then
      perform examscore.fail('auth', '请重新登录。');
    end if;
    delete from examscore.web_handoffs where expires_at <= now();
    insert into examscore.web_handoffs (digest, challenge, teacher_id, student_id)
    values (extensions.digest(p_input->>'code', 'sha256'),
            decode(p_input->>'challenge', 'hex'), session.teacher_id, session.student_id);
    return jsonb_build_object('ok', true);
  end if;

  if p_action = 'web-exchange' then
    if coalesce(p_input->>'code', '') !~ '^[a-f0-9]{64}$' or coalesce(p_input->>'verifier', '') !~ '^[a-f0-9]{64}$' then
      perform examscore.fail('auth', '登录请求已失效，请重新登录。');
    end if;
    delete from examscore.web_handoffs
    where digest = extensions.digest(p_input->>'code', 'sha256')
      and challenge = extensions.digest(p_input->>'verifier', 'sha256')
      and expires_at > now()
    returning * into handoff;
    if not found then
      perform examscore.fail('auth', '登录请求已失效，请重新登录。');
    end if;
    return examscore.issue_session(p_session, handoff.teacher_id, handoff.student_id);
  end if;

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
    if p_action = 'web-register' then
      select i.digest into invite_digest
      from examscore.teacher_invites i
      where i.digest = extensions.digest(p_input->>'code', 'sha256') and i.expires_at > now()
        and (i.teacher_id is null or i.teacher_id = account_id)
      for update;
      if not found then
        return jsonb_build_object('error', 'forbidden', 'message', '邀请码无效、已使用或已过期。');
      end if;
    end if;
    insert into examscore.teachers (id, password_hash) values (account_id, p_input->>'hash')
    on conflict (id) do nothing;
    if not found then
      return jsonb_build_object('error', 'conflict', 'message', '该工号已注册，请直接登录。');
    end if;
    if invite_digest is not null then
      delete from examscore.teacher_invites where digest = invite_digest;
    end if;
    return examscore.issue_session(p_session, account_id, null);
  end if;

  if p_action in ('activate', 'web-activate') then
    update examscore.students s set password_hash = p_input->>'hash'
    where s.id = account_id and s.name = p_input->>'name' and s.password_hash is null
      and exists (select 1 from examscore.members m where m.student_id = s.id)
      and (p_action = 'activate' or exists (
        select 1 from examscore.student_activations a where a.student_id = s.id
        and a.expires_at > now() and a.digest = extensions.digest(p_input->>'code', 'sha256')
      ));
    if not found then
      return jsonb_build_object('error', 'invalid', 'message', '无法设置密码。请核对身份信息，已有密码的学生可直接登录。');
    end if;
    delete from examscore.student_activations where student_id = account_id;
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
  if p_action = 'issue-activation' then
    if coalesce(p_input->>'code', '') !~ '^[a-f0-9]{24}$' then
      perform examscore.fail('invalid', '激活码无效。');
    end if;
    perform 1 from examscore.students s
    join examscore.members m on m.student_id = s.id
    join examscore.classes c on c.id = m.class_id
    where s.id = account_id and s.password_hash is null and c.archived is false
      and c.id = (p_input->>'class_id')::uuid and c.teacher_id = session.teacher_id
    for update of s;
    if not found then
      perform examscore.fail('conflict', '此成员已开通，或当前班级无法为其生成激活码。');
    end if;
    insert into examscore.student_activations (student_id, digest)
    values (account_id, extensions.digest(p_input->>'code', 'sha256'))
    on conflict (student_id) do update set digest = excluded.digest, expires_at = excluded.expires_at;
    return jsonb_build_object('ok', true);
  end if;

  return examscore.manage_class(session.teacher_id, p_action, p_input);
end;
$$;

revoke execute on function examscore.dispatch(boolean, text, text, jsonb) from public, anon, authenticated;
grant execute on function examscore.dispatch(boolean, text, text, jsonb) to service_role;

create or replace function public.examscore_api(p_gateway text, p_action text, p_session text, p_input jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
  if not exists (
    select 1 from examscore.gateway g where g.enabled and g.digest = extensions.digest(p_gateway, 'sha256')
  ) then
    return jsonb_build_object('error', 'unauthorized', 'message', '服务未授权。');
  end if;
  return examscore.dispatch(false, p_action, p_session, p_input);
end;
$$;

create function public.examscore_web_api(p_action text, p_session text, p_input jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$
  select examscore.dispatch(true, p_action, p_session, p_input);
$$;

revoke execute on function public.examscore_api(text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.examscore_web_api(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.examscore_api(text, text, text, jsonb) to service_role;
grant execute on function public.examscore_web_api(text, text, jsonb) to service_role;

-- Remove the empty credential table from the initial staging migration.
drop table examscore.web_gateway_keys;
