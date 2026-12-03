import Papa from "papaparse";

const titles = {
  members: { "学号": "id", "姓名": "name", "密码": "password" },
  scores: { "学号": "id", "分数": "score", "成绩": "score" },
};

export function downloadTemplate(type) {
  const header = type === "members" ? "学号,姓名,密码" : "学号,分数";
  const url = URL.createObjectURL(new Blob(["\uFEFF" + header + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = (type === "members" ? "班级名单" : "成绩录入") + "模板.csv";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readRows(file) {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    const { readSheet } = await import("read-excel-file/browser");
    return readSheet(file);
  }
  if (!lower.endsWith(".csv")) throw new Error("请选择 CSV 或 Excel（.xlsx）文件。");
  const buffer = await file.arrayBuffer();
  let content;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    content = new TextDecoder("gb18030").decode(buffer);
  }
  const parsed = Papa.parse(content, { delimiter: "," });
  if (parsed.errors.length) throw new Error("CSV 格式有误，请检查引号和分隔符。");
  return parsed.data;
}

export async function readImport(file, type) {
  if (file.size > 2_000_000) throw new Error("文件大小须小于 2 MB。");
  const rows = await readRows(file);
  const first = rows.findIndex((row) => row.some((cell) => String(cell ?? "").trim()));
  if (first < 0) throw new Error("表格为空。");
  const keys = rows[first].map((cell) => titles[type][String(cell ?? "").trim().replace(/（可选）|\(可选\)/g, "")] || "");
  const declared = keys.filter(Boolean);
  if (new Set(declared).size !== declared.length) throw new Error("表格中有重复的列名。");
  const required = type === "members" ? ["id", "name"] : ["id", "score"];
  if (!required.every((key) => keys.includes(key))) {
    throw new Error("请使用模板中的列名。");
  }
  const mapped = rows.slice(first + 1).flatMap((row, index) => {
    if (!row.some((cell) => String(cell ?? "").trim())) return [];
    const item = { line: first + index + 2 };
    keys.forEach((key, column) => {
      if (!key) return;
      const value = row[column];
      if (key === "id" && typeof value === "number" && !Number.isSafeInteger(value)) {
        throw new Error("第 " + item.line + " 行学号需在 Excel 中使用文本格式。");
      }
      item[key] = String(value ?? "");
    });
    return [item];
  });
  if (mapped.length === 0) throw new Error("表格没有可导入的数据。");
  if (mapped.length > 500) throw new Error("每次最多导入 500 行，请分批上传。");
  return mapped;
}
