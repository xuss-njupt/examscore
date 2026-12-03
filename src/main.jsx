import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft, GraduationCap, IdCard, LoaderCircle, LogOut, NotebookPen } from "lucide-react";
import { api, publicPortal } from "./api.js";
import { Brand, Busy, ErrorMessage, Field, IconButton, Password } from "./ui.jsx";
import { Teacher } from "./Teacher.jsx";
import { Student } from "./Student.jsx";
import "./styles.css";

function LoginArtwork() {
  return (
    <div className="login-art" aria-hidden="true">
      <div className="art-orbit orbit-one" />
      <div className="art-orbit orbit-two" />
      <div className="art-orbit orbit-three" />
      <div className="art-chart">
        <div className="art-chart-top"><span><GraduationCap size={25} /></span><div><i /><i /></div></div>
        <div className="art-bars"><i /><i /><i /><i /><i /><i /></div>
      </div>
      <div className="art-card"><NotebookPen size={24} /><div><i /><i /></div></div>
      <i className="spark spark-one" /><i className="spark spark-two" /><i className="spark spark-three" />
    </div>
  );
}

function LoginForm({ role, mode, setMode, onLogin, initialId, onSetup }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const teacher = role === "teacher";
  const signingIn = mode === "login";
  const title = signingIn ? (teacher ? "教师登录" : "学生登录") : (teacher ? "教师注册" : "设置学生密码");

  async function handleSubmit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const action = signingIn ? "login" : (teacher ? "register" : "activate");
      const result = await api(action, { ...Object.fromEntries(form), role });
      onLogin(result.user);
    } catch (error) {
      if (error.code === "setup") onSetup(form.get("id"));
      else setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>{title}</h1>
      <form className="login-form" onSubmit={handleSubmit}>
        <Field title={teacher ? "工号" : "学号"}>
          <input
            name="id"
            defaultValue={initialId}
            placeholder={teacher ? "输入工号" : "输入学号"}
            autoComplete="username"
            inputMode={teacher ? "numeric" : "text"}
            maxLength={32}
            required
          />
        </Field>
        {!teacher && !signingIn && (
          <Field title="姓名"><input name="name" autoComplete="name" maxLength={60} required placeholder="与班级名单一致" /></Field>
        )}
        {publicPortal && !signingIn && (
          <Field title={teacher ? "内部邀请码" : "学生激活码"}>
            <input name="code" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={24} required />
          </Field>
        )}
        <Field title={signingIn ? "密码" : "新密码"}>
          <Password
            placeholder={signingIn ? "输入密码" : "至少 6 个字符"}
            minLength={signingIn ? undefined : 6}
            autocomplete={signingIn ? "current-password" : "new-password"}
          />
        </Field>
        <ErrorMessage message={error} />
        <button type="submit" className="button primary login-submit" disabled={busy}>
          {busy && <LoaderCircle className="spin" size={18} aria-hidden="true" />}
          {signingIn ? "登录" : (teacher ? "注册并登录" : "保存并登录")}
        </button>
      </form>
      <button className="text-button login-switch" onClick={() => setMode(signingIn ? "create" : "login")}>
        {!signingIn && <ArrowLeft size={15} aria-hidden="true" />}
        {signingIn ? (teacher ? "注册教师账户" : "首次设置密码") : "返回登录"}
      </button>
    </>
  );
}

function Login({ onLogin }) {
  const [role, setRole] = useState("student");
  const [mode, setMode] = useState("login");
  const [initialId, setInitialId] = useState("");

  function chooseRole(next) {
    setRole(next);
    setMode("login");
    setInitialId("");
  }
  return (
    <main className="login-page">
      <div className="login-layout">
        <LoginArtwork />
        <section className="login-panel">
          <div className="role-switch" aria-label="账户类型">
            <button aria-pressed={role === "student"} onClick={() => chooseRole("student")}>
              <GraduationCap size={18} aria-hidden="true" />学生
            </button>
            <button aria-pressed={role === "teacher"} onClick={() => chooseRole("teacher")}>
              <IdCard size={18} aria-hidden="true" />教师
            </button>
          </div>
          <LoginForm
            key={role + mode}
            role={role}
            mode={mode}
            setMode={setMode}
            onLogin={onLogin}
            initialId={initialId}
            onSetup={(id) => { setInitialId(id); setMode("create"); }}
          />
        </section>
      </div>
    </main>
  );
}

function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    api("session")
      .then((result) => setUser(result.user))
      .catch((error) => setError(error.message))
      .finally(() => setLoading(false));
  }, []);

  const expireSession = useCallback(() => setUser(null), []);

  async function signOut() {
    setLoggingOut(true);
    try {
      await api("logout");
      setUser(null);
      setError("");
    } catch (error) {
      setError(error.message);
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <>
      <header className="site-header">
        <div className="site-header-inner">
          <Brand />
          {user && (
            <div className="account">
              <span className="account-avatar">{user.role === "teacher" ? <IdCard size={18} /> : <GraduationCap size={19} />}</span>
              <span className="account-name">{user.name || user.id}</span>
              <IconButton icon={LogOut} label="退出登录" onClick={signOut} disabled={loggingOut} />
            </div>
          )}
        </div>
      </header>
      {error && <div className="global-error"><ErrorMessage message={error} /></div>}
      {loading && <Busy />}
      {!loading && !user && <Login onLogin={(next) => { setError(""); setUser(next); }} />}
      {user?.role === "teacher" && <Teacher onExpired={expireSession} />}
      {user?.role === "student" && <Student user={user} onExpired={expireSession} />}
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
