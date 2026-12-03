import React, { useEffect, useRef, useState } from "react";
import { ChartNoAxesColumnIncreasing, Eye, EyeOff, LoaderCircle, X } from "lucide-react";

export function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark"><ChartNoAxesColumnIncreasing size={21} /></span>
      <span>成绩查询</span>
    </div>
  );
}

export function IconButton({ icon: Icon, label, className = "", ...props }) {
  return (
    <button type="button" className={"icon-button " + className} aria-label={label} title={label} {...props}>
      <Icon size={18} aria-hidden="true" />
    </button>
  );
}

export function Field({ title, children }) {
  return <label className="field"><span>{title}</span>{children}</label>;
}

export function Password({ autocomplete = "new-password", required = true, ...props }) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="password">
      <input
        name="password"
        type={visible ? "text" : "password"}
        autoComplete={autocomplete}
        required={required}
        maxLength={128}
        {...props}
      />
      <IconButton
        icon={visible ? EyeOff : Eye}
        label={visible ? "隐藏密码" : "显示密码"}
        className="password-toggle"
        onClick={() => setVisible(!visible)}
      />
    </span>
  );
}

export function Busy({ label = "加载中" }) {
  return <div className="busy" role="status"><LoaderCircle className="spin" size={20} />{label}</div>;
}

export function ErrorMessage({ message }) {
  return message && <p className="form-error" role="alert">{message}</p>;
}

export function Empty({ icon: Icon, title }) {
  return <div className="empty"><span><Icon size={25} /></span><p>{title}</p></div>;
}

export function Dialog({ title, children, submit = "保存", onSubmit, onClose, danger = false, wide = false }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function submitForm(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSubmit(new FormData(event.currentTarget));
      onClose();
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className={wide ? "dialog wide-dialog" : "dialog"}
      aria-labelledby="dialog-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
    >
      <header><h2 id="dialog-title">{title}</h2><IconButton icon={X} label="关闭" disabled={busy} onClick={onClose} /></header>
      <form onSubmit={submitForm}>
        <div className="dialog-content">{children}<ErrorMessage message={error} /></div>
        <footer>
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>取消</button>
          <button className={"button " + (danger ? "danger" : "primary")} disabled={busy}>
            {busy && <LoaderCircle className="spin" size={16} aria-hidden="true" />}{submit}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
