import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive, ArchiveRestore, ArrowLeft, BookOpen, ClipboardList, Download, FileSpreadsheet,
  FolderOpen, KeyRound, Pencil, Plus, Search, Trash2, Upload, UserPlus, Users,
} from "lucide-react";
import { api } from "./api.js";
import { Busy, Dialog, Empty, ErrorMessage, Field, IconButton, Password } from "./ui.jsx";
import { downloadTemplate, readImport } from "./spreadsheets.js";

function Records({ children, error, loading, onRetry }) {
  if (error) return (
    <div className="records-error"><ErrorMessage message={error} /><button className="text-button" onClick={onRetry}>重试</button></div>
  );
  return loading ? <Busy /> : children;
}

function useRecords(action, id, onExpired) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const request = useRef(0);
  const reload = useCallback(async () => {
    const version = ++request.current;
    setError("");
    try {
      const result = await api(action, id ? { class_id: id } : {});
      if (version === request.current) setData(result);
    } catch (error) {
      if (version !== request.current) return;
      if (error.status === 401) onExpired();
      else setError(error.message);
    }
  }, [action, id, onExpired]);

  useEffect(() => {
    reload();
    return () => { request.current++; };
  }, [reload]);

  return { data, error, loading: !data, onRetry: reload };
}

function Badge({ kind, children }) {
  return <span className={"badge " + kind}><i />{children}</span>;
}

function SearchInput({ value, onChange }) {
  return (
    <label className="search-input">
      <Search size={17} aria-hidden="true" />
      <input aria-label="搜索学号、姓名" placeholder="搜索学号、姓名" type="search" value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function matches(student, query) {
  const normalized = query.trim().toLowerCase();
  return student.id.toLowerCase().includes(normalized) || student.name.includes(normalized);
}

function ImportDialog({ type, onSubmit, onClose }) {
  const [rows, setRows] = useState([]);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const readVersion = useRef(0);
  const members = type === "members";

  async function pickFile(event) {
    const file = event.target.files[0];
    const version = ++readVersion.current;
    setError("");
    setRows([]);
    setReading(Boolean(file));
    if (!file) return;
    try {
      const next = await readImport(file, type);
      if (version === readVersion.current) setRows(next);
    } catch (error) {
      if (version === readVersion.current) setError(error.message || "无法读取表格。");
    } finally {
      if (version === readVersion.current) setReading(false);
    }
  }

  return (
    <Dialog
      title={members ? "导入班级名单" : "导入分数"}
      submit="确认导入"
      onSubmit={async () => {
        if (reading || !rows.length) throw new Error("请选择有效的表格。");
        await onSubmit(rows);
      }}
      onClose={onClose}
      wide
    >
      <div className="import-file">
        <FileSpreadsheet size={23} aria-hidden="true" />
        <Field title="CSV 或 Excel"><input aria-label="选择表格" type="file" accept=".csv,.xlsx" onChange={pickFile} /></Field>
      </div>
      <button type="button" className="text-button" onClick={() => downloadTemplate(type)}>
        <Download size={16} aria-hidden="true" />下载模板
      </button>
      {reading && <Busy label="读取表格中" />}
      <ErrorMessage message={error} />
      {!!rows.length && (
        <div className="import-preview">
          <p>{rows.length} 条待导入</p>
          <div className="table-scroll">
            <table><thead><tr><th>学号</th><th>{members ? "姓名" : "分数"}</th></tr></thead>
              <tbody>
                {rows.slice(0, 5).map((item) => <tr key={item.line}><td>{item.id}</td><td>{members ? item.name : item.score}</td></tr>)}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function ClassDialog({ model, onSubmit, onClose }) {
  return (
    <Dialog title={model ? "编辑班级" : "新建班级"} onSubmit={(form) => onSubmit(Object.fromEntries(form))} onClose={onClose}>
      <Field title="班级名称"><input name="title" defaultValue={model?.title} maxLength={80} required /></Field>
      <Field title="课程（选填）"><input name="course" defaultValue={model?.course} maxLength={80} /></Field>
    </Dialog>
  );
}

function AssessmentDialog({ current, onSubmit, onClose }) {
  return (
    <Dialog title={current ? "编辑考试" : "新建考试"} onSubmit={(form) => onSubmit(Object.fromEntries(form))} onClose={onClose}>
      <Field title="考试名称"><input name="title" required maxLength={80} defaultValue={current?.title} /></Field>
      <div className="field-grid">
        <Field title="考试日期"><input name="held_on" type="date" defaultValue={current?.held_on || ""} min="1900-01-01" max="9999-12-31" /></Field>
        <Field title="满分"><input name="maximum" type="number" min=".01" max="10000" step=".01" defaultValue={current?.maximum || 100} required /></Field>
      </div>
    </Dialog>
  );
}

function StudentList({ students, archived, showDialog }) {
  const [query, setQuery] = useState("");
  const shown = students.filter((student) => matches(student, query));
  return (
    <>
      <div className="section-toolbar">
        <h2><Users size={19} aria-hidden="true" />成员名单 <span className="count">{students.length}</span></h2>
        <div className="toolbar-actions">
          {students.length > 0 && <SearchInput value={query} onChange={setQuery} />}
          {!archived && (
            <>
              <button className="button secondary" onClick={() => showDialog({ type: "member" })}><UserPlus size={16} aria-hidden="true" />添加成员</button>
              <button className="button primary" onClick={() => showDialog({ type: "members" })}><Upload size={17} aria-hidden="true" />导入名单</button>
            </>
          )}
        </div>
      </div>
      {shown.length === 0 ? (
        <Empty icon={Users} title={query ? "未找到成员" : "暂无成员"} />
      ) : (
        <div className="table-scroll">
          <table className="members-table">
            <thead><tr><th>学号</th><th>姓名</th><th>账户</th>{!archived && <th className="align-right">操作</th>}</tr></thead>
            <tbody>
              {shown.map((student) => (
                <tr key={student.id}>
                  <td className="identifier">{student.id}</td>
                  <td>{student.name}</td>
                  <td><Badge kind={student.active ? "green" : "muted"}>{student.active ? "已开通" : "待设置"}</Badge></td>
                  {!archived && (
                    <td className="align-right">
                      <IconButton icon={KeyRound} label={"为 " + student.name + " 重置密码"} onClick={() => showDialog({ type: "reset-password", student })} />
                      <IconButton icon={Trash2} label={"移除 " + student.name} onClick={() => showDialog({ type: "remove", student })} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ScoreList({ current, students, archived, showDialog, onBack }) {
  const [query, setQuery] = useState("");
  const shown = students.filter((student) => matches(student, query));
  const published = Boolean(current.published_at);
  return (
    <>
      <div className="section-toolbar exam-detail">
        <div className="exam-title">
          <IconButton icon={ArrowLeft} label="返回考试列表" onClick={onBack} />
          <div>
            <h2>{current.title}</h2>
            <p>{current.held_on ? current.held_on + " · " : ""}满分 {current.maximum}<Badge kind={published ? "green" : "muted"}>{published ? "已发布" : "草稿"}</Badge></p>
          </div>
        </div>
        {!archived && (
          <div className="toolbar-actions">
            <IconButton icon={Pencil} label="编辑考试" onClick={() => showDialog({ type: "assessment", current })} />
            <button className="button secondary" onClick={() => showDialog({ type: "scores", current })}><Upload size={17} aria-hidden="true" />导入分数</button>
            <button className={"button " + (published ? "secondary" : "primary")} onClick={() => showDialog({ type: "publish", current })}>{published ? "撤回成绩" : "发布成绩"}</button>
          </div>
        )}
      </div>
      {!!students.length && <div className="scores-search"><SearchInput value={query} onChange={setQuery} /></div>}
      {!shown.length ? (
        <Empty icon={Users} title={query ? "未找到成员" : "暂无可录入的成员"} />
      ) : (
        <div className="table-scroll">
          <table className="members-table">
            <thead><tr><th>学号</th><th>姓名</th><th>分数</th>{!archived && <th className="align-right">操作</th>}</tr></thead>
            <tbody>
              {shown.map((student) => {
                const score = current.scores[student.id] ?? null;
                return (
                  <tr key={student.id}><td className="identifier">{student.id}</td><td>{student.name}</td>
                    <td>{score ?? <span className="muted-text">未录入</span>}</td>
                    {!archived && <td className="align-right"><IconButton icon={Pencil} label={"录入 " + student.name + " 的分数"} onClick={() => showDialog({ type: "score", current, student, score })} /></td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ExamList({ assessments, archived, onOpen, showDialog }) {
  return (
    <>
      <div className="section-toolbar">
        <h2><ClipboardList size={19} aria-hidden="true" />考试列表 <span className="count">{assessments.length}</span></h2>
        {!archived && <button className="button primary" onClick={() => showDialog({ type: "assessment" })}><Plus size={17} aria-hidden="true" />新建考试</button>}
      </div>
      {!assessments.length ? <Empty icon={ClipboardList} title="暂无考试" /> : (
        <div className="exam-list">
          {assessments.map((exam) => (
            <button type="button" className="exam-item" key={exam.id} onClick={() => onOpen(exam.id)}>
              <span className="exam-item-icon"><ClipboardList size={20} aria-hidden="true" /></span>
              <span className="exam-item-title"><strong>{exam.title}</strong><span>{exam.held_on ? exam.held_on + " · " : ""}满分 {exam.maximum}</span></span>
              <Badge kind={exam.published_at ? "green" : "muted"}>{exam.published_at ? "已发布" : "草稿"}</Badge>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function ClassWorkspace({ model, refreshClasses, onExpired }) {
  const records = useRecords("class-detail", model.id, onExpired);
  const [tab, setTab] = useState("members");
  const [exam, setExam] = useState("");
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState("");
  const current = records.data?.assessments.find((item) => item.id === exam);
  const close = () => setDialog(null);

  async function update(action, input, refreshed = true) {
    setNotice("");
    try {
      const result = await api(action, { ...input, class_id: model.id });
      if (refreshed) await records.onRetry();
      return result;
    } catch (error) {
      if (error.status === 401) onExpired();
      throw error;
    }
  }

  async function importMembers(rows) {
    const result = await update("import-members", { rows });
    await refreshClasses();
    let summary = "新增 " + result.added + " 位成员";
    if (result.existing) summary += "，" + result.existing + " 位已在本班";
    if (result.kept_passwords) summary += "，保留 " + result.kept_passwords + " 个既有账户的密码设置";
    setNotice(summary + "。");
  }

  async function importScores(current, rows, allowBlank = false) {
    const result = await update("save-scores", { assessment_id: current.id, rows, allow_blank: allowBlank });
    setNotice("已保存 " + result.saved + " 条分数。");
  }

  return (
    <div className="class-workspace">
      <header className="workspace-heading">
        <div>
          <div className="workspace-title">
            <h1>{model.title}</h1>
            {model.archived && <Badge kind="muted">已归档</Badge>}
          </div>
          {model.course && <p><BookOpen size={16} aria-hidden="true" />{model.course}</p>}
        </div>
        <div className="toolbar-actions">
          {!model.archived && <IconButton icon={Pencil} label="编辑班级" onClick={() => setDialog({ type: "edit" })} />}
          <IconButton icon={model.archived ? ArchiveRestore : Archive} label={model.archived ? "恢复班级" : "归档班级"} onClick={() => setDialog({ type: "archive" })} />
        </div>
      </header>
      <nav className="tabs" aria-label="班级管理">
        <button aria-current={tab === "members" ? "page" : undefined} onClick={() => { setTab("members"); setNotice(""); }}><Users size={18} aria-hidden="true" />成员</button>
        <button aria-current={tab === "exams" ? "page" : undefined} onClick={() => { setTab("exams"); setNotice(""); }}><ClipboardList size={18} aria-hidden="true" />考试与成绩</button>
      </nav>
      {notice && <p className="notice" role="status">{notice}</p>}
      <section className="surface">
        <Records {...records}>
          {records.data && (tab === "members" ? (
            <StudentList students={records.data.students} archived={model.archived} showDialog={setDialog} />
          ) : current ? (
            <ScoreList key={current.id} current={current} students={records.data.students} archived={model.archived} showDialog={setDialog} onBack={() => setExam("")} />
          ) : (
            <ExamList assessments={records.data.assessments} archived={model.archived} onOpen={setExam} showDialog={setDialog} />
          ))}
        </Records>
      </section>
      {dialog?.type === "edit" && <ClassDialog model={model} onClose={close} onSubmit={async (input) => { await update("update-class", input, false); await refreshClasses(); }} />}
      {dialog?.type === "archive" && (
        <Dialog title={model.archived ? "恢复班级" : "归档班级"} submit={model.archived ? "恢复" : "归档"} onClose={close} onSubmit={async () => {
          await update("archive-class", { archived: !model.archived }, false);
          await refreshClasses();
        }}>
          <p>{model.archived ? "恢复后可继续管理成员和考试。" : "归档后暂停编辑。学生仍可查询已发布的成绩。"}</p>
        </Dialog>
      )}
      {dialog?.type === "member" && (
        <Dialog title="添加成员" onClose={close} onSubmit={(form) => importMembers([Object.fromEntries(form)])}>
          <Field title="学号"><input name="id" maxLength={32} required /></Field>
          <Field title="姓名"><input name="name" maxLength={60} required /></Field>
          <Field title="初始密码（选填）"><Password required={false} minLength={6} /></Field>
        </Dialog>
      )}
      {dialog?.type === "members" && <ImportDialog type="members" onClose={close} onSubmit={importMembers} />}
      {dialog?.type === "reset-password" && (
        <Dialog title={"重置密码 · " + dialog.student.name} submit="重置密码" onClose={close} onSubmit={async (form) => {
          const password = form.get("password");
          await update("reset-student-password", { id: dialog.student.id, password });
          setNotice(password ? "已为 " + dialog.student.name + " 设置临时密码。" : dialog.student.name + " 可以重新设置密码。");
        }}>
          <Field title="临时密码（可留空）"><Password required={false} minLength={6} /></Field>
          <p>留空后，学生可自行设置新密码。重置后，该学生需在所有设备上重新登录。</p>
        </Dialog>
      )}
      {dialog?.type === "remove" && (
        <Dialog title="移除成员" submit="移除" danger onClose={close} onSubmit={async () => {
          await update("remove-member", { id: dialog.student.id });
          await refreshClasses();
        }}>
          <p>移除 {dialog.student.name} 后，将删除该成员在本班的分数。</p>
        </Dialog>
      )}
      {dialog?.type === "assessment" && <AssessmentDialog current={dialog.current} onClose={close} onSubmit={async (input) => {
        const result = await update("save-assessment", { ...input, assessment_id: dialog.current?.id });
        setExam(result.id);
      }} />}
      {dialog?.type === "score" && (
        <Dialog title={"录入分数 · " + dialog.student.name} onClose={close} onSubmit={(form) => importScores(dialog.current, [{ id: dialog.student.id, score: form.get("score") }], true)}>
          <Field title={"分数（满分 " + dialog.current.maximum + "）"}>
            <input type="number" name="score" min="0" max={dialog.current.maximum} step=".01" defaultValue={dialog.score ?? ""} placeholder="留空可清除已有分数" />
          </Field>
        </Dialog>
      )}
      {dialog?.type === "scores" && <ImportDialog type="scores" onClose={close} onSubmit={(rows) => importScores(dialog.current, rows)} />}
      {dialog?.type === "publish" && (
        <Dialog title={dialog.current.published_at ? "撤回成绩" : "发布成绩"} submit={dialog.current.published_at ? "撤回" : "发布"} onClose={close} onSubmit={() => update("publish-assessment", { assessment_id: dialog.current.id, published: !dialog.current.published_at })}>
          <p>{dialog.current.published_at ? "撤回后，学生将暂时无法查询本次考试成绩。" : "发布后，学生可以查询本次考试中自己的分数。"} </p>
        </Dialog>
      )}
    </div>
  );
}

export function Teacher({ onExpired }) {
  const records = useRecords("classes", null, onExpired);
  const classes = records.data?.classes || [];
  const [selected, setSelected] = useState("");
  const [creating, setCreating] = useState(false);
  const model = classes.find((item) => item.id === selected) || classes[0];

  return (
    <main className="teacher-page">
      <aside className="class-rail">
        <div className="rail-title"><h2>班级</h2><IconButton icon={Plus} label="新建班级" onClick={() => setCreating(true)} /></div>
        {model && (
          <>
            <nav className="class-list" aria-label="选择班级">
              {classes.map((item) => (
                <button key={item.id} aria-current={item.id === model.id ? "page" : undefined} onClick={() => setSelected(item.id)}>
                  {item.archived ? <Archive size={18} aria-hidden="true" /> : <FolderOpen size={18} aria-hidden="true" />}
                  <span>{item.title}</span><small>{item.member_count}</small>
                </button>
              ))}
            </nav>
            <select className="class-select" aria-label="选择班级" value={model.id} onChange={(event) => setSelected(event.target.value)}>
              {classes.map((item) => <option key={item.id} value={item.id}>{item.title}{item.archived ? "（归档）" : ""}</option>)}
            </select>
          </>
        )}
      </aside>
      <div className="teacher-main">
        <Records {...records}>
          {model ? <ClassWorkspace key={model.id} model={model} refreshClasses={records.onRetry} onExpired={onExpired} /> : (
            <section className="surface teacher-empty"><Empty icon={FolderOpen} title="暂无班级" /><button className="button primary" onClick={() => setCreating(true)}><Plus size={17} aria-hidden="true" />新建班级</button></section>
          )}
        </Records>
      </div>
      {creating && <ClassDialog onClose={() => setCreating(false)} onSubmit={async (input) => {
        try {
          const result = await api("create-class", input);
          setSelected(result.id);
          await records.onRetry();
        } catch (error) {
          if (error.status === 401) onExpired();
          throw error;
        }
      }} />}
    </main>
  );
}
