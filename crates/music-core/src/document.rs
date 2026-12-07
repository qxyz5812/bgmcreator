use serde_json::Value;
use thiserror::Error;

use crate::project::Project;

/// Errors raised while turning text into a project document.
#[derive(Debug, Error)]
pub enum ProjectError {
    #[error("invalid JSON: {0}")]
    Parse(#[from] serde_json::Error),
}

/// A parsed project document that keeps every field, including unknown ones.
///
/// The document is the source of truth for saves; `Project` is only a typed view of
/// the fields this version understands.
#[derive(Debug, Clone, PartialEq)]
pub struct ProjectDocument {
    value: Value,
}

impl ProjectDocument {
    /// Parse JSON text without validating the schema.
    pub fn parse(json: &str) -> Result<Self, ProjectError> {
        Ok(Self {
            value: serde_json::from_str(json)?,
        })
    }

    /// Wrap an already parsed value.
    pub fn from_value(value: Value) -> Self {
        Self { value }
    }

    /// Raw document value, unknown fields included.
    pub fn as_value(&self) -> &Value {
        &self.value
    }

    /// Pretty-printed JSON, unknown fields preserved.
    pub fn to_pretty_string(&self) -> Result<String, ProjectError> {
        Ok(serde_json::to_string_pretty(&self.value)?)
    }

    /// Typed view of the known fields; unknown fields are ignored.
    ///
    /// JSON Schema `integer` also accepts integral floats (`7680.0`), so they are
    /// normalized before deserializing into the integer fields of `Project`.
    pub fn project(&self) -> Result<Project, ProjectError> {
        let mut value = self.value.clone();
        normalize_integral_numbers(&mut value);
        Ok(serde_json::from_value(value)?)
    }
}

fn normalize_integral_numbers(value: &mut Value) {
    match value {
        Value::Number(number) => {
            if number.as_i64().is_some() || number.as_u64().is_some() {
                return;
            }
            let Some(float) = number.as_f64() else {
                return;
            };
            if !float.is_finite() || float.fract() != 0.0 {
                return;
            }
            if (0.0..=u64::MAX as f64).contains(&float) {
                *number = serde_json::Number::from(float as u64);
            } else if (i64::MIN as f64..=i64::MAX as f64).contains(&float) {
                *number = serde_json::Number::from(float as i64);
            }
        }
        Value::Array(items) => {
            for item in items {
                normalize_integral_numbers(item);
            }
        }
        Value::Object(map) => {
            for item in map.values_mut() {
                normalize_integral_numbers(item);
            }
        }
        _ => {}
    }
}
