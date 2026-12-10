//! Validation of a SoundSource manifest (`docs/contracts/sound-source.md` §3).
//!
//! Two layers, like the project validator:
//!
//! 1. the embedded JSON Schema checks everything a single manifest can decide
//!    (shape, types, enums, ranges, unknown fields, path form);
//! 2. cross-object invariants (unique preset ids, `default_preset` / `role_defaults`
//!    pointing at existing presets) are checked here because JSON Schema cannot
//!    express them.
//!
//! The contract (§6) only defines `E_FORMAT_UNSUPPORTED` and `E_LICENSE_MISSING` for
//! the manifest itself, so every structural problem maps to one of those two.

use std::collections::HashSet;
use std::sync::OnceLock;

use jsonschema::error::ValidationErrorKind;
use jsonschema::ValidationError;
use serde_json::Value;

use crate::validation::{ValidationIssue, ValidationReport};

/// The SoundSource schema, embedded so the validator can never drift from the contract.
const SOUND_SOURCE_SCHEMA_JSON: &str = include_str!("../../../schemas/sound-source.schema.json");

/// Validate one parsed SoundSource manifest. Never panics on malformed input.
pub fn validate_sound_source(value: &Value) -> ValidationReport {
    let mut ctx = Context {
        root: value,
        errors: Vec::new(),
        schema_paths: HashSet::new(),
    };
    ctx.check_schema();
    ctx.check_invariants();
    ValidationReport {
        valid: ctx.errors.is_empty(),
        errors: ctx.errors,
        warnings: Vec::new(),
    }
}

/// Whether the license info forbids export/packaging (contract §5).
///
/// `unknown` and `not_allowed` allow local preview but block export; `allowed` blocks
/// only when the license block is missing.
pub fn export_blocked_by_license(value: &Value) -> bool {
    // Fail closed on a malformed license block: a license is only usable when it is an
    // object with a non-empty name.
    let licensed = value
        .get("license")
        .and_then(Value::as_object)
        .and_then(|license| license.get("name"))
        .and_then(Value::as_str)
        .is_some_and(|name| !name.is_empty());
    let allowed = value.get("commercial_use").and_then(Value::as_str) == Some("allowed");
    !licensed || !allowed
}

fn validator() -> &'static jsonschema::Validator {
    static VALIDATOR: OnceLock<jsonschema::Validator> = OnceLock::new();
    VALIDATOR.get_or_init(|| {
        let schema: Value = serde_json::from_str(SOUND_SOURCE_SCHEMA_JSON)
            .expect("embedded sound-source.schema.json is valid JSON");
        jsonschema::options()
            .should_validate_formats(true)
            .build(&schema)
            .expect("embedded sound-source.schema.json compiles")
    })
}

fn issue(
    code: &str,
    path: impl Into<String>,
    message: impl Into<String>,
    hint: impl Into<String>,
) -> ValidationIssue {
    ValidationIssue {
        code: code.to_owned(),
        path: path.into(),
        message: message.into(),
        hint: Some(hint.into()),
    }
}

/// Append one JSON Pointer token, escaping `~` and `/` per RFC 6901.
fn child_path(parent: &str, token: &str) -> String {
    let token = token.replace('~', "~0").replace('/', "~1");
    format!("{parent}/{token}")
}

/// Map a JSON Schema failure to contract issues (contract §6).
///
/// One schema error can yield several issues (`additionalProperties` lists every unknown
/// property under one path).
fn schema_issues(error: &ValidationError) -> Vec<ValidationIssue> {
    let path = error.instance_path().to_string();
    let value = error.instance();

    match error.kind() {
        ValidationErrorKind::Required { property } => {
            let name = property.as_str().unwrap_or_default();
            // `required` fails on the parent object, so the pointer needs the child token.
            let field_path = child_path(&path, name);
            if name == "license" || name == "commercial_use" {
                return vec![issue(
                    "E_LICENSE_MISSING",
                    field_path,
                    format!("sound source has no '{name}'"),
                    "补上 license（name 必填，url/attribution 可选）与 commercial_use（allowed/not_allowed/unknown）；缺许可证的音源不可用。",
                )];
            }
            vec![issue(
                "E_FORMAT_UNSUPPORTED",
                field_path,
                format!("missing required field '{name}'"),
                "按 docs/contracts/sound-source.md §3 补上该必填字段。",
            )]
        }
        ValidationErrorKind::Enum { .. } if path == "/type" => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            format!("unknown sound source type {value}"),
            "type 只接受 sf2、sfz、wav-folder、synth；其他格式需要对应 provider。",
        )],
        ValidationErrorKind::Enum { .. } => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            format!("{value} is not an allowed value"),
            "检查该字段的取值范围（见 docs/contracts/sound-source.md §3）。",
        )],
        ValidationErrorKind::Not { .. } if path == "/path" => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            "path must be relative and must not contain '..' segments, backslashes or a drive letter",
            "使用相对于 manifest 目录的路径，例如 \"GM_Basic.sf2\" 或 \"samples/piano/\"。",
        )],
        ValidationErrorKind::AdditionalProperties { unexpected } => unexpected
            .iter()
            .map(|name| {
                issue(
                    "E_FORMAT_UNSUPPORTED",
                    child_path(&path, name),
                    format!("unknown field '{name}'"),
                    "删除该字段，或确认 manifest_version 是否支持它。",
                )
            })
            .collect(),
        _ => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            format!("{error}"),
            "按 docs/contracts/sound-source.md §3 检查字段名、类型、取值范围与必填项。",
        )],
    }
}

struct Context<'a> {
    root: &'a Value,
    errors: Vec<ValidationIssue>,
    /// Instance paths the schema already rejected; cross-object checks skip those.
    schema_paths: HashSet<String>,
}

impl<'a> Context<'a> {
    fn check_schema(&mut self) {
        for error in validator().iter_errors(self.root) {
            let path = error.instance_path().to_string();
            self.errors.extend(schema_issues(&error));
            self.schema_paths.insert(path);
        }
    }

    fn schema_failed(&self, path: &str) -> bool {
        self.schema_paths.contains(path)
    }

    fn check_invariants(&mut self) {
        let Some(presets) = self.root.get("presets").and_then(Value::as_array) else {
            return;
        };

        // 1. preset ids are unique inside the manifest.
        let mut ids: HashSet<&str> = HashSet::new();
        for (i, preset) in presets.iter().enumerate() {
            let Some(id) = preset.get("id").and_then(Value::as_str) else {
                continue;
            };
            if !ids.insert(id) {
                let path = format!("/presets/{i}/id");
                if !self.schema_failed(&path) {
                    self.errors.push(issue(
                        "E_FORMAT_UNSUPPORTED",
                        path,
                        format!("duplicate preset id '{id}'"),
                        "preset id 必须在 manifest 内唯一，工程通过它引用音色。",
                    ));
                }
            }
        }

        // 2. default_preset and role_defaults values name an existing preset.
        if let Some(id) = self.root.get("default_preset").and_then(Value::as_str) {
            if !ids.contains(id) && !self.schema_failed("/default_preset") {
                self.errors.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    "/default_preset",
                    format!("preset '{id}' not found in presets"),
                    "把 default_preset 改成 presets 中的某个 id，或删掉该字段。",
                ));
            }
        }

        if let Some(defaults) = self.root.get("role_defaults").and_then(Value::as_object) {
            for (role, value) in defaults {
                let Some(id) = value.as_str() else {
                    continue;
                };
                let path = child_path("/role_defaults", role);
                if !ids.contains(id) && !self.schema_failed(&path) {
                    self.errors.push(issue(
                        "E_FORMAT_UNSUPPORTED",
                        path,
                        format!("preset '{id}' not found in presets"),
                        "把该声部的默认值改成 presets 中的某个 id，或删掉该条目。",
                    ));
                }
            }
        }
    }
}
