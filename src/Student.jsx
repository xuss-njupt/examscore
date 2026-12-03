import React, { useEffect, useState } from "react";
import { BookOpen, CalendarDays, ClipboardList, GraduationCap } from "lucide-react";
import { api } from "./api.js";
import { Busy, Empty, ErrorMessage } from "./ui.jsx";

export function Student({ user, onExpired }) {
  const [results, setResults] = useState(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    api("results").then((data) => {
      if (active) setResults(data.results);
    }).catch((error) => {
      if (!active) return;
      if (error.status === 401) onExpired();
      else setError(error.message);
    });
    return () => { active = false; };
  }, []);

  const classes = Array.from(new Map(results?.map((result) => [result.class_id, result.class_title])).entries());
  const visible = (results || []).filter((result) => !filter || result.class_id === filter);

  return (
    <main className="student-page">
      <header className="student-heading">
        <div className="student-heading-icon"><GraduationCap size={27} aria-hidden="true" /></div>
        <div><h1>我的成绩</h1><p>{user.name}<span className="name-dot">·</span>{user.id}</p></div>
      </header>
      <section className="surface">
        <div className="section-toolbar">
          <h2><ClipboardList size={19} aria-hidden="true" />成绩记录</h2>
          {classes.length > 1 && (
            <select aria-label="按班级筛选" value={filter} onChange={(event) => setFilter(event.target.value)}>
              <option value="">全部班级</option>
              {classes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          )}
        </div>
        <ErrorMessage message={error} />
        {!results && !error && <Busy />}
        {results && visible.length === 0 && <Empty icon={ClipboardList} title="暂无已发布成绩" />}
        {visible.length > 0 && (
          <ul className="results">
            {visible.map((record) => (
              <li key={record.assessment_id}>
                <div className="result-icon"><BookOpen size={21} aria-hidden="true" /></div>
                <div className="result-title">
                  <h3>{record.title}</h3>
                  <p>{record.course ? record.course + " · " : ""}{record.class_title}</p>
                </div>
                {record.held_on && <div className="result-date"><CalendarDays size={16} aria-hidden="true" />{record.held_on}</div>}
                <div className="result-score" aria-label={"得分 " + record.score + "，满分 " + record.maximum}>
                  <strong>{record.score}</strong><span> / {record.maximum}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
