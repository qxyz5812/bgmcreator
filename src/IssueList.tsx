import type { ValidationIssue } from "./tauri";

export function IssueList({ title, issues }: { title?: string; issues: ValidationIssue[] }) {
  const list = (
    <ul className="issues">
      {issues.map((issue, index) => (
        <li key={index}>
          <code>{issue.code}</code> <span className="path">{issue.path || "/"}</span>
          <p>{issue.message}</p>
          {issue.hint && <p className="hint">{issue.hint}</p>}
        </li>
      ))}
    </ul>
  );
  if (title === undefined) return list;
  return (
    <div>
      <h3>{title}</h3>
      {list}
    </div>
  );
}
