use tree_sitter::Node;

fn git_query(words: &[String]) -> bool {
    if words.first().map(String::as_str) != Some("git") {
        return false;
    }
    match words.get(1).map(String::as_str) {
        Some("symbolic-ref") => {
            words[2..]
                .iter()
                .filter(|arg| arg.as_str() == "HEAD")
                .count()
                == 1
                && words[2..]
                    .iter()
                    .all(|arg| matches!(arg.as_str(), "--short" | "--quiet" | "-q" | "HEAD"))
        }
        Some("rev-parse") => {
            words.len() >= 3
                && words[2..].iter().all(|arg| {
                    !arg.starts_with('-')
                        || matches!(
                            arg.as_str(),
                            "--verify"
                                | "--quiet"
                                | "-q"
                                | "--short"
                                | "--abbrev-ref"
                                | "--symbolic-full-name"
                        )
                })
        }
        Some("branch") => words[2..] == ["--show-current"],
        Some("diff") => {
            words.iter().any(|arg| arg == "--no-ext-diff")
                && words.iter().any(|arg| arg == "--no-textconv")
                && words.len() >= 3
                && words[2..].iter().all(|arg| {
                    matches!(
                        arg.as_str(),
                        "--cached"
                            | "--staged"
                            | "--quiet"
                            | "--check"
                            | "--exit-code"
                            | "--no-ext-diff"
                            | "--no-textconv"
                    )
                })
                && words[2..]
                    .iter()
                    .any(|arg| matches!(arg.as_str(), "--quiet" | "--check"))
        }
        _ => false,
    }
}

fn literal_words(node: Node<'_>, script: &str) -> Option<Vec<String>> {
    let commands = super::split(&script[node.byte_range()]).ok()?;
    (commands.len() == 1)
        .then(|| commands.into_iter().next())
        .flatten()
}

fn expression(node: Node<'_>, script: &str) -> bool {
    if literal_words(node, script).is_some() {
        return true;
    }
    match node.kind() {
        "command_substitution" => {
            let mut cursor = node.walk();
            let commands = node.named_children(&mut cursor).collect::<Vec<_>>();
            commands.len() == 1
                && commands[0].kind() == "command"
                && literal_words(commands[0], script).is_some_and(|words| git_query(&words))
        }
        "string" | "concatenation" => {
            let mut cursor = node.walk();
            let valid = node
                .named_children(&mut cursor)
                .all(|child| child.kind() == "string_content" || expression(child, script));
            valid
        }
        _ => false,
    }
}

pub(super) fn check(node: Node<'_>, script: &str) -> bool {
    if node.kind() != "command" {
        return false;
    }
    let Some(name) = node
        .child_by_field_name("name")
        .and_then(|name| literal_words(name, script))
        .and_then(|words| words.into_iter().next())
    else {
        return false;
    };
    let mut cursor = node.walk();
    if node
        .children(&mut cursor)
        .enumerate()
        .any(|(index, child)| {
            child.is_named()
                && !matches!(
                    node.field_name_for_child(index as u32),
                    Some("name" | "argument")
                )
        })
    {
        return false;
    }
    if name == "test" {
        let mut cursor = node.walk();
        let valid = node
            .children_by_field_name("argument", &mut cursor)
            .all(|child| expression(child, script));
        return valid;
    }
    let Some(words) = literal_words(node, script) else {
        return false;
    };
    git_query(&words)
        || name == "set"
            && words.len() > 1
            && words[1..]
                .iter()
                .all(|arg| matches!(arg.as_str(), "-e" | "-u" | "-eu" | "-ue"))
}

pub(super) fn preserves_stdin(node: Node<'_>, script: &str) -> bool {
    fn check(node: Node<'_>, script: &str, depth: usize) -> bool {
        if depth > 32 {
            return false;
        }
        if node.kind() == "command"
            && literal_words(node, script).is_some_and(|words| {
                words.first().is_some_and(|w| w == "git")
                    && words.get(1).is_some_and(|w| w == "diff")
            })
        {
            return false;
        }
        let mut cursor = node.walk();
        let valid = node
            .named_children(&mut cursor)
            .all(|child| check(child, script, depth + 1));
        valid
    }
    check(node, script, 0)
}
