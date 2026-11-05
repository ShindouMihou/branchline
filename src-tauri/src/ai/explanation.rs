use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommandSection {
    pub title: String,
    pub command: String,
    pub explanation: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Explanation {
    pub summary: String,
    pub reason: String,
    pub impact: String,
    #[serde(default)]
    pub uncertainties: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<CommandSection>,
}

impl Explanation {
    pub(super) fn validate_sections(&self) -> Result<(), String> {
        if self.sections.len() > 32 {
            return Err("Use at most 32 meaningful command sections.".into());
        }
        for section in &self.sections {
            if section.title.trim().is_empty()
                || section.title.chars().count() > 80
                || section.explanation.trim().is_empty()
                || section.explanation.chars().count() > 1000
                || section.command.trim().is_empty()
                || section.command.len() > 131_070
            {
                return Err("Each command section needs a title (1–80 characters), an explanation (1–1000 characters), and nonempty exact command text.".into());
            }
        }
        Ok(())
    }

    pub(super) fn validate_command(&self, command: &str) -> Result<(), String> {
        self.validate_sections()?;
        let mut offset = 0;
        for (index, section) in self.sections.iter().enumerate() {
            let found = command[offset..].find(&section.command).ok_or_else(|| format!("Section {} does not match unused exact command text in source order. Keep the command unchanged and correct the section text or grouping.", index+1))?;
            offset += found + section.command.len();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn description(sections: serde_json::Value) -> Explanation {
        serde_json::from_value(json!({"summary":"Publish work","reason":"Share the update","impact":"Commit and push","uncertainties":[],"sections":sections})).unwrap()
    }
    #[test]
    fn sections_bind_exact_ordered_text_without_changing_the_command() {
        let explanation = description(json!([
            {"title":"Commit","command":"git commit -m '保存'","explanation":"Save the staged files locally."},
            {"title":"Push","command":"git push origin HEAD:feature","explanation":"Publish after the commit succeeds."}
        ]));
        let command = "git commit -m '保存' && git push origin HEAD:feature";
        assert!(explanation.validate_command(command).is_ok());
        assert!(explanation
            .validate_command("git push origin HEAD:feature && git commit -m '保存'")
            .is_err());
        assert!(explanation
            .validate_command("git commit -m 'different' && git push origin HEAD:feature")
            .is_err());
    }
    #[test]
    fn old_clients_remain_valid_and_sections_never_imply_verified_execution() {
        let explanation: Explanation = serde_json::from_value(
            json!({"summary":"Publish","reason":"Share","impact":"Push","uncertainties":[]}),
        )
        .unwrap();
        assert!(explanation
            .validate_command("any unchanged shell text")
            .is_ok());
        assert!(serde_json::to_value(explanation)
            .unwrap()
            .get("sections")
            .is_none());
        let quoted = description(
            json!([{ "title":"AI claim", "command":"git push", "explanation":"An unverified interpretation." }]),
        );
        assert!(quoted.validate_command("printf '%s' 'git push'").is_ok());
    }
    #[test]
    fn repeated_text_requires_distinct_occurrences_and_limits_are_enforced() {
        let section =
            json!({"title":"Check","command":"git status","explanation":"Read current state."});
        let description = description(json!([section.clone(), section.clone()]));
        assert!(description
            .validate_command("git status && git status")
            .is_ok());
        assert!(description.validate_command("git status").is_err());
        let mut too_many = description.clone();
        too_many.sections = vec![description.sections[0].clone(); 33];
        assert!(too_many.validate_sections().is_err());
        let mut empty = description;
        empty.sections[0].explanation = " ".into();
        assert!(empty.validate_sections().is_err());
    }
}
