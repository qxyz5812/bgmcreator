import { invoke } from "@tauri-apps/api/core";

export type ValidationIssue = {
  code: string;
  path: string;
  message: string;
  hint?: string;
};

export type ValidationReport = {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
};

/** True inside the Tauri webview, false in a plain browser. */
export function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export function validateJson(json: string): Promise<ValidationReport> {
  return invoke<ValidationReport>("validate_project_json", { json });
}
