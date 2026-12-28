//! List styles for the editor. Markdown has three bullet markers that mean the same to
//! other apps, so Emerald gives each its own look: `- ` dots, `* ` dashes, `+ ` arrows.
//! Numbered lists use `1. `. The Android app does the same (mobile/src/lists.ts).

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ListStyle {
    Bullet,
    Dash,
    Arrow,
    Number,
}

/// Every style with its id (for commands), its name and what it looks like.
pub const STYLES: [(ListStyle, &str, &str, &str); 4] = [
    (ListStyle::Bullet, "list-bullet", "Bullets", "•"),
    (ListStyle::Dash, "list-dash", "Dashes", "–"),
    (ListStyle::Arrow, "list-arrow", "Arrows", "›"),
    (ListStyle::Number, "list-number", "Numbers", "1."),
];

/// A list item's line taken apart.
struct Item<'a> {
    indent: &'a str,
    style: ListStyle,
    /// A numbered item's number.
    number: u64,
    /// `[ ] ` or `[x] `, or nothing.
    task: &'a str,
    rest: &'a str,
}

fn split_indent(line: &str) -> (&str, &str) {
    line.split_at(line.len() - line.trim_start_matches([' ', '\t']).len())
}

fn item(line: &str) -> Option<Item<'_>> {
    let (indent, s) = split_indent(line);
    let digits = s.len() - s.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let (style, number, after) = if digits > 0 {
        let after = s[digits..].strip_prefix(". ").or_else(|| s[digits..].strip_prefix(") "))?;
        (ListStyle::Number, s[..digits].parse().ok()?, after)
    } else if let Some(after) = s.strip_prefix("- ") {
        (ListStyle::Bullet, 0, after)
    } else if let Some(after) = s.strip_prefix("* ") {
        (ListStyle::Dash, 0, after)
    } else {
        (ListStyle::Arrow, 0, s.strip_prefix("+ ")?)
    };
    let boxed = ["[ ] ", "[x] ", "[X] "].iter().any(|b| after.starts_with(b));
    let (task, rest) = after.split_at(if boxed { 4 } else { 0 });
    Some(Item { indent, style, number, task, rest })
}

/// The list style of a line, or `None` when it isn't a list item.
pub fn style_of(line: &str) -> Option<ListStyle> {
    item(line).map(|i| i.style)
}

/// Give `lines` the list style `style`; if every line with text has it already, take the
/// list marker away instead. `before` is the line above the first one, so a numbered list
/// that's being extended counts on from it.
fn apply(lines: &[&str], style: ListStyle, before: &str) -> Vec<String> {
    let mut items = lines.iter().filter(|l| !l.trim().is_empty()).peekable();
    let off = items.peek().is_some() && items.all(|l| style_of(l) == Some(style));
    // The next number at each indent.
    let mut next: Vec<(&str, u64)> = Vec::new();
    if let Some(i) = item(before).filter(|i| i.style == ListStyle::Number) {
        next.push((i.indent, i.number.saturating_add(1)));
    }
    let mut out = Vec::with_capacity(lines.len());
    for &line in lines {
        if line.trim().is_empty() && lines.len() > 1 {
            out.push(line.to_owned());
            continue;
        }
        let (indent, task, rest) = match item(line) {
            Some(i) => (i.indent, i.task, i.rest),
            None => {
                let (indent, rest) = split_indent(line);
                (indent, "", rest)
            }
        };
        if off {
            out.push(format!("{indent}{rest}"));
            continue;
        }
        let marker = match style {
            ListStyle::Bullet => "-".to_owned(),
            ListStyle::Dash => "*".to_owned(),
            ListStyle::Arrow => "+".to_owned(),
            ListStyle::Number => {
                // Deeper levels count again from 1 under each item.
                next.retain(|(k, _)| k.len() <= indent.len());
                let n = match next.iter_mut().find(|(k, _)| *k == indent) {
                    Some((_, n)) => {
                        *n = n.saturating_add(1);
                        *n - 1
                    }
                    None => {
                        next.push((indent, 2));
                        1
                    }
                };
                format!("{n}.")
            }
        };
        out.push(format!("{indent}{marker} {task}{rest}"));
    }
    out
}

/// Give the lines the selection `a..b` (character positions) touches the list style
/// `style`, or take it away if they have it already. Returns the new text and selection:
/// a cursor stays at its place in the line's text, a selection covers the changed lines.
pub fn set_style(text: &str, a: usize, b: usize, style: ListStyle) -> (String, usize, usize) {
    let chars: Vec<char> = text.chars().collect();
    let (a, b) = (a.min(b).min(chars.len()), a.max(b).min(chars.len()));
    let first = chars[..a].iter().rposition(|c| *c == '\n').map_or(0, |i| i + 1);
    // A selection that ends right after a line break doesn't take in the line after it.
    let last = if b > a && chars[b - 1] == '\n' { b - 1 } else { b };
    let end = chars[last..].iter().position(|c| *c == '\n').map_or(chars.len(), |i| last + i);
    let head: String = chars[..first].iter().collect();
    let body: String = chars[first..end].iter().collect();
    let before = head.strip_suffix('\n').map_or("", |h| h.rsplit('\n').next().unwrap_or(""));
    let lines: Vec<&str> = body.split('\n').collect();
    let new = apply(&lines, style, before).join("\n");
    let len = new.chars().count();
    let sel = if a == b {
        let at = first + len.saturating_sub(end - a);
        (at, at)
    } else {
        (first, first + len)
    };
    let tail: String = chars[end..].iter().collect();
    (format!("{head}{new}{tail}"), sel.0, sel.1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ListStyle::*;

    #[test]
    fn recognises_each_style() {
        for (line, want) in [("- a", Some(Bullet)), ("* a", Some(Dash)), ("  + a", Some(Arrow)), ("12. a", Some(Number)), ("3) a", Some(Number)), ("plain", None), ("-no space", None), ("**bold**", None), ("2026 was", None)] {
            assert_eq!(style_of(line), want, "{line}");
        }
    }
    #[test]
    fn plain_lines_become_a_list() {
        assert_eq!(apply(&["a", "b"], Dash, ""), ["* a", "* b"]);
        assert_eq!(apply(&["a", "", "b"], Arrow, ""), ["+ a", "", "+ b"]);
        assert_eq!(apply(&[""], Bullet, ""), ["- "]);
    }
    #[test]
    fn numbers_count_per_level_and_go_on_from_above() {
        assert_eq!(apply(&["a", "b", "  c", "  d", "e", "  f"], Number, ""), ["1. a", "2. b", "  1. c", "  2. d", "3. e", "  1. f"]);
        assert_eq!(apply(&["c"], Number, "2. b"), ["3. c"]);
        assert_eq!(apply(&["c"], Number, "- b"), ["1. c"]);
    }
    #[test]
    fn switching_keeps_task_boxes_and_the_same_style_removes_the_list() {
        assert_eq!(apply(&["- [ ] a", "- [x] b"], Number, ""), ["1. [ ] a", "2. [x] b"]);
        assert_eq!(apply(&["1. a", "- b"], Dash, ""), ["* a", "* b"]);
        assert_eq!(apply(&["* a", "", "* b"], Dash, ""), ["a", "", "b"]);
    }
    #[test]
    fn selection_follows_the_text() {
        // A cursor stays before the same letter, also after characters of several bytes.
        assert_eq!(set_style("x\nüber\ny", 4, 4, Dash), ("x\n* über\ny".into(), 6, 6));
        assert_eq!(set_style("* ab", 3, 3, Dash), ("ab".into(), 1, 1));
        assert_eq!(set_style("* ab", 0, 0, Dash), ("ab".into(), 0, 0));
        // A selection covers the lines it touched, so another style can follow.
        assert_eq!(set_style("a\nb\nc", 0, 4, Number), ("1. a\n2. b\nc".into(), 0, 9));
        assert_eq!(set_style("", 0, 0, Arrow), ("+ ".into(), 2, 2));
        assert_eq!(set_style("1. a\nb", 99, 99, Number), ("1. a\n2. b".into(), 9, 9));
    }
}
