use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Hard cap on any individual terminal configuration file read during startup probing (512 KiB).
const MAX_CONFIG_FILE_BYTES: usize = 512 * 1024;
const MAX_FONT_FAMILY_CHARS: usize = 128;
const MAX_FONT_FAMILIES: usize = 8;
const MAX_PLIST_DEPTH: usize = 64;

/// CSS generic families and global keywords that must never be accepted as concrete terminal fonts.
const CSS_GENERIC_FAMILIES: &[&str] = &[
    "monospace",
    "sans-serif",
    "serif",
    "ui-monospace",
    "ui-sans-serif",
    "ui-serif",
    "ui-rounded",
    "system-ui",
    "cursive",
    "fantasy",
    "emoji",
    "math",
    "fangsong",
    "inherit",
    "initial",
    "unset",
    "revert",
    "revert-layer",
];

/// PostScript weight/style suffixes stripped when normalizing iTerm2 `Normal Font` PostScript names.
const POSTSCRIPT_STYLE_SUFFIXES: &[&str] = &[
    "-BoldItalic",
    "-BoldOblique",
    "-ExtraLight",
    "-UltraLight",
    "-SemiBold",
    "-DemiBold",
    "-ExtraBold",
    "-Regular",
    "-Medium",
    "-Oblique",
    "-Italic",
    "-Retina",
    "-Normal",
    "-Light",
    "-Roman",
    "-Book",
    "-Thin",
    "-Bold",
    "-Heavy",
    "-Black",
];

fn strip_bom(input: &str) -> &str {
    input.strip_prefix('\u{feff}').unwrap_or(input)
}

fn is_safe_font_char(c: char) -> bool {
    !c.is_control() && (c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '+'))
}

fn is_css_generic_family(name: &str) -> bool {
    CSS_GENERIC_FAMILIES
        .iter()
        .any(|g| name.eq_ignore_ascii_case(g))
}

fn strip_matching_outer_quotes(mut s: &str) -> &str {
    loop {
        s = s.trim();
        let bytes = s.as_bytes();
        if bytes.len() >= 2
            && ((bytes[0] == b'"' && bytes[bytes.len() - 1] == b'"')
                || (bytes[0] == b'\'' && bytes[bytes.len() - 1] == b'\''))
        {
            s = &s[1..s.len() - 1];
        } else {
            return s;
        }
    }
}

/// Strips an optional trailing numeric point size (e.g. `"MesloLGS-NF-Regular 13"` or
/// `"JetBrains Mono 12.5"`) while leaving font names that end in non-size tokens untouched.
fn strip_trailing_font_size(raw: &str) -> &str {
    let trimmed = raw.trim();
    let Some((prefix, last)) = trimmed.rsplit_once(' ') else {
        return trimmed;
    };
    let prefix = prefix.trim_end();
    if prefix.is_empty() || last.is_empty() {
        return trimmed;
    }
    if is_positive_decimal_size(last) {
        prefix
    } else {
        trimmed
    }
}

fn is_positive_decimal_size(token: &str) -> bool {
    let mut seen_dot = false;
    let mut digits_before = 0usize;
    let mut digits_after = 0usize;
    for b in token.bytes() {
        if b.is_ascii_digit() {
            if seen_dot {
                digits_after += 1;
            } else {
                digits_before += 1;
            }
        } else if b == b'.' && !seen_dot {
            seen_dot = true;
        } else {
            return false;
        }
    }
    if digits_before == 0 || (seen_dot && digits_after == 0) {
        return false;
    }
    token
        .parse::<f32>()
        .is_ok_and(|n| n.is_finite() && n > 0.0)
}

/// Strips JSONC `//` line comments, `/* ... */` block comments, and trailing commas before
/// `}` or `]` while preserving JSON string literals and escapes (`\"`, `\\`).
pub fn strip_jsonc(input: &str) -> String {
    let bytes = strip_bom(input).as_bytes();

    // Pass 1: Strip // and /* ... */ comments while preserving string literals verbatim.
    let mut no_comments = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    let mut in_string = false;
    let mut escaped = false;

    while i < bytes.len() {
        let b = bytes[i];
        if in_string {
            no_comments.push(b);
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if b == b'"' {
            in_string = true;
            no_comments.push(b);
            i += 1;
        } else if b == b'/' && bytes.get(i + 1) == Some(&b'/') {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            if i < bytes.len() {
                no_comments.push(b'\n');
                i += 1;
            }
        } else if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            i += 2;
            while i < bytes.len() {
                if bytes[i] == b'*' && bytes.get(i + 1) == Some(&b'/') {
                    i += 2;
                    break;
                }
                i += 1;
            }
            no_comments.push(b' ');
        } else {
            no_comments.push(b);
            i += 1;
        }
    }

    // Pass 2: Strip trailing commas immediately preceding `}` or `]` (ignoring whitespace).
    let mut out = Vec::with_capacity(no_comments.len());
    let mut j = 0usize;
    in_string = false;
    escaped = false;

    while j < no_comments.len() {
        let b = no_comments[j];
        if in_string {
            out.push(b);
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            j += 1;
            continue;
        }

        if b == b'"' {
            in_string = true;
            out.push(b);
            j += 1;
        } else if b == b',' {
            let mut k = j + 1;
            while k < no_comments.len() && matches!(no_comments[k], b' ' | b'\t' | b'\r' | b'\n') {
                k += 1;
            }
            if k < no_comments.len() && matches!(no_comments[k], b'}' | b']') {
                j += 1;
            } else {
                out.push(b);
                j += 1;
            }
        } else {
            out.push(b);
            j += 1;
        }
    }

    String::from_utf8(out).unwrap_or_default()
}

/// Sanitizes a comma-separated terminal font family list into a safe, deduplicated string.
///
/// Splits on `,`, trims outer matching single/double quotes and whitespace, rejects empty
/// entries, CSS generic families, control characters, quotes, backslashes, and CSS/HTML syntax
/// characters, caps each family to `<= 128` chars and the list to `<= 8` unique
/// (case-insensitive) entries, and joins them with `", "`.
pub fn sanitize_terminal_font_list(raw: &str) -> Option<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for part in raw.split(',') {
        if out.len() >= MAX_FONT_FAMILIES {
            break;
        }
        let candidate = strip_matching_outer_quotes(part).trim();
        if candidate.is_empty() {
            continue;
        }
        if candidate.chars().count() > MAX_FONT_FAMILY_CHARS {
            continue;
        }
        if is_css_generic_family(candidate) {
            continue;
        }
        if !candidate.chars().all(is_safe_font_char) {
            continue;
        }
        if !candidate.chars().any(|c| c.is_alphanumeric()) {
            continue;
        }
        let key = candidate.to_lowercase();
        if seen.insert(key) {
            out.push(candidate.to_string());
        }
    }

    if out.is_empty() {
        None
    } else {
        Some(out.join(", "))
    }
}

fn normalize_guid(guid: &str) -> &str {
    guid.trim().trim_start_matches('{').trim_end_matches('}').trim()
}

fn extract_wt_profile_font(profile: &serde_json::Value) -> Option<String> {
    let modern = profile
        .get("font")
        .and_then(|f| f.get("face"))
        .and_then(|v| v.as_str())
        .and_then(sanitize_terminal_font_list);
    if modern.is_some() {
        return modern;
    }
    profile
        .get("fontFace")
        .and_then(|v| v.as_str())
        .and_then(sanitize_terminal_font_list)
}

/// Parses Windows Terminal `settings.json` (JSONC) for the active default profile font face,
/// falling back to `profiles.defaults.font.face` (and legacy `fontFace`).
pub fn parse_windows_terminal_font(jsonc: &str) -> Option<String> {
    let cleaned = strip_jsonc(jsonc);
    let root: serde_json::Value = serde_json::from_str(&cleaned).ok()?;
    let profiles = root.get("profiles")?;

    let default_guid = root
        .get("defaultProfile")
        .and_then(|v| v.as_str())
        .map(normalize_guid)
        .filter(|g| !g.is_empty());

    let profile_list = match profiles {
        serde_json::Value::Object(map) => map.get("list").and_then(|v| v.as_array()),
        serde_json::Value::Array(arr) => Some(arr),
        _ => None,
    };

    if let (Some(target_guid), Some(list)) = (default_guid, profile_list) {
        for item in list {
            let Some(item_guid) = item.get("guid").and_then(|v| v.as_str()) else {
                continue;
            };
            if normalize_guid(item_guid).eq_ignore_ascii_case(target_guid) {
                if let Some(font) = extract_wt_profile_font(item) {
                    return Some(font);
                }
                break;
            }
        }
    }

    if let Some(defaults) = profiles.as_object().and_then(|m| m.get("defaults"))
        && let Some(font) = extract_wt_profile_font(defaults)
    {
        return Some(font);
    }

    None
}

/// Parses VS Code `settings.json` (JSONC) for `"terminal.integrated.fontFamily"`.
pub fn parse_vscode_terminal_font(jsonc: &str) -> Option<String> {
    let cleaned = strip_jsonc(jsonc);
    let root: serde_json::Value = serde_json::from_str(&cleaned).ok()?;
    let raw = root
        .get("terminal.integrated.fontFamily")
        .and_then(|v| v.as_str())?;
    sanitize_terminal_font_list(raw)
}

/// Strips a `#` comment outside single/double quotes.
fn strip_hash_comment(line: &str) -> &str {
    let bytes = line.as_bytes();
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;

    for (idx, &b) in bytes.iter().enumerate() {
        if in_double {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_double = false;
            }
            continue;
        }
        if in_single {
            if b == b'\'' {
                in_single = false;
            }
            continue;
        }
        match b {
            b'"' => in_double = true,
            b'\'' => in_single = true,
            b'#' => return &line[..idx],
            _ => {}
        }
    }
    line
}

/// Parses Ghostty `config` for `font-family = ...` lines (ignoring `#` comments and merging
/// multiple lines in order; an empty `font-family =` resets previously declared families).
pub fn parse_ghostty_font(conf: &str) -> Option<String> {
    let mut families: Vec<String> = Vec::new();
    for raw_line in strip_bom(conf).lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((key, val)) = trimmed.split_once('=') else {
            continue;
        };
        if key.trim() != "font-family" {
            continue;
        }
        let val = strip_hash_comment(val).trim();
        let unquoted = strip_matching_outer_quotes(val).trim();
        if unquoted.is_empty() {
            families.clear();
        } else {
            families.push(unquoted.to_string());
        }
    }
    if families.is_empty() {
        return None;
    }
    sanitize_terminal_font_list(&families.join(", "))
}

fn extract_kitty_family_spec(val: &str) -> Option<&str> {
    // Look for `family=...` at the start of the value or after whitespace.
    let bytes = val.as_bytes();
    let needle = b"family=";
    let mut start = None;
    let mut i = 0usize;
    while i + needle.len() <= bytes.len() {
        let at_boundary = i == 0 || bytes[i - 1].is_ascii_whitespace();
        if at_boundary && &bytes[i..i + needle.len()] == needle {
            start = Some(i + needle.len());
            break;
        }
        i += 1;
    }
    let pos = start?;
    let rest = &val[pos..];
    if let Some(after_quote) = rest.strip_prefix('"') {
        let end = after_quote.find('"')?;
        return Some(&after_quote[..end]);
    }
    if let Some(after_quote) = rest.strip_prefix('\'') {
        let end = after_quote.find('\'')?;
        return Some(&after_quote[..end]);
    }
    // Unquoted `family=Name` possibly followed by another Kitty `key=val` option (e.g. `style=Regular`).
    let mut end = rest.len();
    for (idx, part) in split_whitespace_with_offsets(rest) {
        if idx > 0 && part.contains('=') {
            end = idx;
            break;
        }
    }
    Some(rest[..end].trim())
}

fn split_whitespace_with_offsets(s: &str) -> Vec<(usize, &str)> {
    let mut out = Vec::new();
    let mut in_word = false;
    let mut word_start = 0usize;
    for (idx, ch) in s.char_indices() {
        if ch.is_whitespace() {
            if in_word {
                out.push((word_start, &s[word_start..idx]));
                in_word = false;
            }
        } else if !in_word {
            word_start = idx;
            in_word = true;
        }
    }
    if in_word {
        out.push((word_start, &s[word_start..]));
    }
    out
}

/// Parses Kitty `kitty.conf` for `font_family ...` (ignoring `#` comments and `auto`,
/// and supporting Kitty's `family="Name"` / `family=Name` descriptor syntax).
pub fn parse_kitty_font(conf: &str) -> Option<String> {
    let mut current: Option<String> = None;

    for raw_line in strip_bom(conf).lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some(rest) = trimmed.strip_prefix("font_family") else {
            continue;
        };
        if !rest.starts_with(|c: char| c.is_ascii_whitespace()) {
            continue;
        }
        let val = strip_hash_comment(rest).trim();
        if val.is_empty() || val.eq_ignore_ascii_case("auto") {
            current = None;
            continue;
        }
        let candidate = extract_kitty_family_spec(val).unwrap_or(val);
        if candidate.trim().eq_ignore_ascii_case("auto") {
            current = None;
            continue;
        }
        current = sanitize_terminal_font_list(candidate);
    }

    current
}

fn parse_toml_string_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = rest.chars();
        while let Some(c) = chars.next() {
            match c {
                '"' => return Some(out),
                '\\' => match chars.next()? {
                    '"' => out.push('"'),
                    '\\' => out.push('\\'),
                    't' => out.push('\t'),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    other => out.push(other),
                },
                other => out.push(other),
            }
        }
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('\'') {
        let end = rest.find('\'')?;
        return Some(rest[..end].to_string());
    }
    None
}

fn extract_toml_inline_table_family(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let inner = trimmed.strip_prefix('{')?.strip_suffix('}')?;
    let bytes = inner.as_bytes();
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let mut start = 0usize;

    for (idx, &b) in bytes.iter().enumerate() {
        if in_double {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_double = false;
            }
            continue;
        }
        if in_single {
            if b == b'\'' {
                in_single = false;
            }
            continue;
        }
        match b {
            b'"' => in_double = true,
            b'\'' => in_single = true,
            b',' => {
                if let Some(found) = parse_toml_kv_family(&inner[start..idx]) {
                    return Some(found);
                }
                start = idx + 1;
            }
            _ => {}
        }
    }
    parse_toml_kv_family(&inner[start..])
}

fn parse_toml_kv_family(entry: &str) -> Option<String> {
    let (k, v) = entry.split_once('=')?;
    if k.trim() != "family" {
        return None;
    }
    parse_toml_string_value(v)
}

fn normalize_toml_dotted_key(raw: &str) -> String {
    raw.split('.')
        .map(|seg| seg.trim().trim_matches('"').trim_matches('\''))
        .collect::<Vec<_>>()
        .join(".")
}

/// Section-aware TOML parser for Alacritty `alacritty.toml` reading `family = "..."` under
/// `[font.normal]` (including inline/dotted forms) with `[font]` fallback.
pub fn parse_alacritty_font(toml_text: &str) -> Option<String> {
    let mut section = String::new();
    let mut normal_family: Option<String> = None;
    let mut fallback_family: Option<String> = None;

    for raw_line in strip_bom(toml_text).lines() {
        let line = strip_hash_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("[[") && line.ends_with("]]") {
            section.clear();
            continue;
        }
        if let Some(inner) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            section = normalize_toml_dotted_key(inner);
            continue;
        }
        let Some((raw_key, raw_val)) = line.split_once('=') else {
            continue;
        };
        let key = normalize_toml_dotted_key(raw_key);
        let full_key = if section.is_empty() {
            key
        } else {
            format!("{section}.{key}")
        };

        if full_key == "font.normal.family" {
            if let Some(val) = parse_toml_string_value(raw_val)
                .and_then(|s| sanitize_terminal_font_list(&s))
            {
                normal_family = Some(val);
            }
        } else if full_key == "font.normal" {
            if let Some(val) = extract_toml_inline_table_family(raw_val)
                .and_then(|s| sanitize_terminal_font_list(&s))
            {
                normal_family = Some(val);
            }
        } else if full_key == "font.family"
            && let Some(val) =
                parse_toml_string_value(raw_val).and_then(|s| sanitize_terminal_font_list(&s))
        {
            fallback_family = Some(val);
        }
    }

    normal_family.or(fallback_family)
}

/// Parses KDE `konsolerc` for `DefaultProfile=` under `[Desktop Entry]`.
/// Rejects path traversal segments, path separators, and control characters.
pub fn parse_konsolerc_default_profile(rc: &str) -> Option<String> {
    let mut in_desktop_entry = false;
    for raw_line in strip_bom(rc).lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if let Some(inner) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            in_desktop_entry = inner.trim() == "Desktop Entry";
            continue;
        }
        if !in_desktop_entry {
            continue;
        }
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        if key.trim() != "DefaultProfile" {
            continue;
        }
        let profile = val.trim();
        if profile.is_empty()
            || profile == "."
            || profile.len() > 255
            || profile.contains('/')
            || profile.contains('\\')
            || profile.contains("..")
            || profile.chars().any(|c| c.is_control())
        {
            return None;
        }
        return Some(profile.to_string());
    }
    None
}

/// Parses a KDE Konsole `.profile` INI file for `Font=<Family>,<Size>,...` under `[Appearance]`.
pub fn parse_konsole_font(profile_ini: &str) -> Option<String> {
    let mut in_appearance = false;
    for raw_line in strip_bom(profile_ini).lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if let Some(inner) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            in_appearance = inner.trim() == "Appearance";
            continue;
        }
        if !in_appearance {
            continue;
        }
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        if key.trim() != "Font" {
            continue;
        }
        let family = val.split(',').next()?.trim();
        return sanitize_terminal_font_list(family);
    }
    None
}

// ============================================================================
// Lightweight zero-dependency XML plist parser for iTerm2
// ============================================================================

#[derive(Debug, PartialEq, Eq)]
enum XmlToken<'a> {
    OpenTag(&'a str),
    CloseTag(&'a str),
    SelfClosingTag(&'a str),
    Text(&'a str),
}

struct XmlTokenizer<'a> {
    src: &'a str,
    pos: usize,
}

impl<'a> XmlTokenizer<'a> {
    fn new(src: &'a str) -> Self {
        Self { src, pos: 0 }
    }

    fn rest(&self) -> &'a str {
        &self.src[self.pos..]
    }

    fn next_token(&mut self) -> Option<XmlToken<'a>> {
        loop {
            let rest = self.rest();
            if rest.is_empty() {
                return None;
            }
            if rest.starts_with("<!--") {
                if let Some(end) = rest.find("-->") {
                    self.pos += end + 3;
                    continue;
                }
                self.pos = self.src.len();
                return None;
            }
            if rest.starts_with("<?") {
                if let Some(end) = rest.find("?>") {
                    self.pos += end + 2;
                    continue;
                }
                self.pos = self.src.len();
                return None;
            }
            if rest.starts_with("<!") {
                if let Some(end) = rest.find('>') {
                    self.pos += end + 1;
                    continue;
                }
                self.pos = self.src.len();
                return None;
            }
            if rest.starts_with('<') {
                let end = rest.find('>')?;
                let inner = rest[1..end].trim();
                self.pos += end + 1;
                if let Some(name) = inner.strip_prefix('/') {
                    let tag = name.split_whitespace().next().unwrap_or("");
                    return Some(XmlToken::CloseTag(tag));
                }
                if let Some(stripped) = inner.strip_suffix('/') {
                    let tag = stripped.split_whitespace().next().unwrap_or("");
                    return Some(XmlToken::SelfClosingTag(tag));
                }
                let tag = inner.split_whitespace().next().unwrap_or("");
                return Some(XmlToken::OpenTag(tag));
            }
            let next_lt = rest.find('<').unwrap_or(rest.len());
            let text = &rest[..next_lt];
            self.pos += next_lt;
            if text.trim().is_empty() {
                continue;
            }
            return Some(XmlToken::Text(text));
        }
    }

    fn next_non_text_token(&mut self) -> Option<XmlToken<'a>> {
        while let Some(tok) = self.next_token() {
            if !matches!(tok, XmlToken::Text(_)) {
                return Some(tok);
            }
        }
        None
    }

    fn read_element_text(&mut self, tag: &str) -> Option<String> {
        let mut raw = String::new();
        while let Some(tok) = self.next_token() {
            match tok {
                XmlToken::Text(t) => raw.push_str(t),
                XmlToken::CloseTag(c) if c == tag => return Some(unescape_xml(&raw)),
                _ => return None,
            }
        }
        None
    }

    fn skip_element_body(&mut self, open_tag: &str, depth: usize) -> bool {
        if depth > MAX_PLIST_DEPTH {
            return false;
        }
        while let Some(tok) = self.next_token() {
            match tok {
                XmlToken::CloseTag(c) if c == open_tag => return true,
                XmlToken::OpenTag(child) => {
                    if !self.skip_element_body(child, depth + 1) {
                        return false;
                    }
                }
                XmlToken::SelfClosingTag(_) | XmlToken::Text(_) => {}
                XmlToken::CloseTag(_) => return false,
            }
        }
        false
    }

    fn skip_next_value(&mut self, depth: usize) -> bool {
        if depth > MAX_PLIST_DEPTH {
            return false;
        }
        match self.next_non_text_token() {
            Some(XmlToken::SelfClosingTag(_)) => true,
            Some(XmlToken::OpenTag(tag)) => self.skip_element_body(tag, depth + 1),
            _ => false,
        }
    }
}

fn unescape_xml(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            let decoded = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
            } else {
                out.push('&');
                out.push_str(entity);
                out.push(';');
            }
            rest = &after[semi + 1..];
        } else {
            out.push('&');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

fn normalize_iterm2_font_name(raw: &str) -> Option<String> {
    let without_size = strip_trailing_font_size(raw).trim();
    if without_size.is_empty() {
        return None;
    }

    // If iTerm2 stored a PostScript name (no spaces, e.g. `MesloLGS-NF-Regular` or
    // `Menlo-Regular`), strip the trailing PostScript style suffix and convert remaining
    // hyphens to spaces so CSS `font-family` resolves the actual family name cleanly.
    if !without_size.contains(' ') {
        for suffix in POSTSCRIPT_STYLE_SUFFIXES {
            if without_size.len() > suffix.len()
                && without_size[without_size.len() - suffix.len()..]
                    .eq_ignore_ascii_case(suffix)
            {
                let stem = &without_size[..without_size.len() - suffix.len()];
                let family = stem.replace('-', " ");
                return sanitize_terminal_font_list(&family);
            }
        }
    }

    sanitize_terminal_font_list(without_size)
}

/// Lightweight zero-dependency XML plist parser for iTerm2 (`com.googlecode.iterm2.plist`).
/// Extracts `Default Bookmark Guid` -> matching `New Bookmarks` dict `Normal Font`,
/// stripping trailing point sizes and normalizing PostScript style suffixes.
/// Binary `bplist00` inputs return `None` cleanly.
pub fn parse_iterm2_xml_plist_font(xml: &str) -> Option<String> {
    let trimmed = strip_bom(xml).trim_start();
    if trimmed.is_empty() || trimmed.starts_with("bplist") {
        return None;
    }

    let mut tok = XmlTokenizer::new(trimmed);
    // Advance to the root `<dict>` inside `<plist>`.
    loop {
        match tok.next_non_text_token()? {
            XmlToken::OpenTag("dict") => break,
            XmlToken::OpenTag("plist") => continue,
            _ => return None,
        }
    }

    let mut default_guid: Option<String> = None;
    let mut bookmarks: Vec<(Option<String>, Option<String>)> = Vec::new();

    while let Some(t) = tok.next_non_text_token() {
        match t {
            XmlToken::CloseTag("dict") => break,
            XmlToken::OpenTag("key") => {
                let key = tok.read_element_text("key")?;
                match key.as_str() {
                    "Default Bookmark Guid" => match tok.next_non_text_token()? {
                        XmlToken::OpenTag("string") => {
                            default_guid = tok.read_element_text("string");
                        }
                        XmlToken::SelfClosingTag(_) => {}
                        XmlToken::OpenTag(other) => {
                            if !tok.skip_element_body(other, 2) {
                                return None;
                            }
                        }
                        _ => return None,
                    },
                    "New Bookmarks" => match tok.next_non_text_token()? {
                        XmlToken::OpenTag("array") => {
                            while let Some(elem) = tok.next_non_text_token() {
                                match elem {
                                    XmlToken::CloseTag("array") => break,
                                    XmlToken::OpenTag("dict") => {
                                        let mut bm_guid: Option<String> = None;
                                        let mut bm_font: Option<String> = None;
                                        while let Some(bt) = tok.next_non_text_token() {
                                            match bt {
                                                XmlToken::CloseTag("dict") => break,
                                                XmlToken::OpenTag("key") => {
                                                    let bkey = tok.read_element_text("key")?;
                                                    match bkey.as_str() {
                                                        "Guid" => match tok.next_non_text_token()? {
                                                            XmlToken::OpenTag("string") => {
                                                                bm_guid =
                                                                    tok.read_element_text("string");
                                                            }
                                                            XmlToken::SelfClosingTag(_) => {}
                                                            XmlToken::OpenTag(other) => {
                                                                if !tok.skip_element_body(other, 4)
                                                                {
                                                                    return None;
                                                                }
                                                            }
                                                            _ => return None,
                                                        },
                                                        "Normal Font" => {
                                                            match tok.next_non_text_token()? {
                                                                XmlToken::OpenTag("string") => {
                                                                    bm_font = tok
                                                                        .read_element_text("string");
                                                                }
                                                                XmlToken::SelfClosingTag(_) => {}
                                                                XmlToken::OpenTag(other) => {
                                                                    if !tok
                                                                        .skip_element_body(other, 4)
                                                                    {
                                                                        return None;
                                                                    }
                                                                }
                                                                _ => return None,
                                                            }
                                                        }
                                                        _ => {
                                                            if !tok.skip_next_value(4) {
                                                                return None;
                                                            }
                                                        }
                                                    }
                                                }
                                                _ => return None,
                                            }
                                        }
                                        bookmarks.push((bm_guid, bm_font));
                                    }
                                    XmlToken::SelfClosingTag(_) => {}
                                    XmlToken::OpenTag(other) => {
                                        if !tok.skip_element_body(other, 3) {
                                            return None;
                                        }
                                    }
                                    _ => return None,
                                }
                            }
                        }
                        XmlToken::SelfClosingTag(_) => {}
                        XmlToken::OpenTag(other) => {
                            if !tok.skip_element_body(other, 2) {
                                return None;
                            }
                        }
                        _ => return None,
                    },
                    _ => {
                        if !tok.skip_next_value(2) {
                            return None;
                        }
                    }
                }
            }
            _ => return None,
        }
    }

    let target = default_guid?.trim().to_string();
    if target.is_empty() {
        return None;
    }
    for (guid, font) in bookmarks {
        if let Some(g) = guid
            && g.trim().eq_ignore_ascii_case(&target)
            && let Some(raw_font) = font
        {
            return normalize_iterm2_font_name(&raw_font);
        }
    }
    None
}

// ============================================================================
// Bounded file I/O & Cross-Platform System Terminal Font Probing
// ============================================================================

fn read_config_bounded(path: &Path) -> Option<String> {
    let file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_CONFIG_FILE_BYTES as u64 {
        return None;
    }
    let mut buf = Vec::with_capacity((meta.len() as usize).min(MAX_CONFIG_FILE_BYTES));
    let mut reader = file.take((MAX_CONFIG_FILE_BYTES + 1) as u64);
    reader.read_to_end(&mut buf).ok()?;
    if buf.len() > MAX_CONFIG_FILE_BYTES {
        return None;
    }
    String::from_utf8(buf).ok()
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
#[derive(Clone, Copy)]
enum ProbeParser {
    Ghostty,
    Kitty,
    Alacritty,
    ITerm2XmlPlist,
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
fn apply_probe_parser(parser: ProbeParser, text: &str) -> Option<String> {
    match parser {
        ProbeParser::Ghostty => parse_ghostty_font(text),
        ProbeParser::Kitty => parse_kitty_font(text),
        ProbeParser::Alacritty => parse_alacritty_font(text),
        ProbeParser::ITerm2XmlPlist => parse_iterm2_xml_plist_font(text),
    }
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
fn probe_candidates_by_newest_mtime(candidates: Vec<(PathBuf, ProbeParser)>) -> Option<String> {
    let mut existing: Vec<(SystemTime, usize, PathBuf, ProbeParser)> = candidates
        .into_iter()
        .enumerate()
        .filter_map(|(order, (path, parser))| {
            let meta = fs::metadata(&path).ok()?;
            if !meta.is_file() || meta.len() > MAX_CONFIG_FILE_BYTES as u64 {
                return None;
            }
            let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
            Some((mtime, order, path, parser))
        })
        .collect();

    // Sort by newest mtime first; tie-break by declaration order.
    existing.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    for (_, _, path, parser) in existing {
        if let Some(text) = read_config_bounded(&path)
            && let Some(font) = apply_probe_parser(parser, &text)
        {
            return Some(font);
        }
    }
    None
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn resolve_xdg_dir(env_var: &str, fallback_rel: &str) -> Option<PathBuf> {
    if let Some(val) = std::env::var_os(env_var) {
        let p = PathBuf::from(val);
        if p.is_absolute() {
            return Some(p);
        }
    }
    crate::home_dir().ok().map(|h| h.join(fallback_rel))
}

/// Read-only, zero-subprocess, fail-silent OS probe for the user's primary system terminal font.
///
/// Individual config reads are bounded to `<= 512 KiB` so oversized or malformed files never
/// stall daemon startup.
pub fn probe_system_terminal_font() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            let wt_paths = [
                local
                    .join("Packages")
                    .join("Microsoft.WindowsTerminal_8wekyb3d8bbwe")
                    .join("LocalState")
                    .join("settings.json"),
                local
                    .join("Packages")
                    .join("Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe")
                    .join("LocalState")
                    .join("settings.json"),
                local
                    .join("Microsoft")
                    .join("Windows Terminal")
                    .join("settings.json"),
            ];
            for path in wt_paths {
                if let Some(text) = read_config_bounded(&path)
                    && let Some(font) = parse_windows_terminal_font(&text)
                {
                    return Some(font);
                }
            }
        }

        let app_data = std::env::var_os("APPDATA").map(PathBuf::from);
        if let Some(ref roaming) = app_data {
            let alacritty = roaming.join("alacritty").join("alacritty.toml");
            if let Some(text) = read_config_bounded(&alacritty)
                && let Some(font) = parse_alacritty_font(&text)
            {
                return Some(font);
            }
        }
        if let Ok(home) = crate::home_dir() {
            let alacritty = home.join(".config").join("alacritty").join("alacritty.toml");
            if let Some(text) = read_config_bounded(&alacritty)
                && let Some(font) = parse_alacritty_font(&text)
            {
                return Some(font);
            }
        }
        if let Some(ref roaming) = app_data {
            let vscode = roaming.join("Code").join("User").join("settings.json");
            if let Some(text) = read_config_bounded(&vscode)
                && let Some(font) = parse_vscode_terminal_font(&text)
            {
                return Some(font);
            }
        }
        None
    }

    #[cfg(target_os = "macos")]
    {
        let home = crate::home_dir().ok()?;
        let candidates = vec![
            (
                home.join("Library/Application Support/com.mitchellh.ghostty/config"),
                ProbeParser::Ghostty,
            ),
            (home.join(".config/ghostty/config"), ProbeParser::Ghostty),
            (home.join(".config/kitty/kitty.conf"), ProbeParser::Kitty),
            (
                home.join(".config/alacritty/alacritty.toml"),
                ProbeParser::Alacritty,
            ),
            (
                home.join("Library/Preferences/com.googlecode.iterm2.plist"),
                ProbeParser::ITerm2XmlPlist,
            ),
        ];
        if let Some(font) = probe_candidates_by_newest_mtime(candidates) {
            return Some(font);
        }
        let vscode = home.join("Library/Application Support/Code/User/settings.json");
        if let Some(text) = read_config_bounded(&vscode)
            && let Some(font) = parse_vscode_terminal_font(&text)
        {
            return Some(font);
        }
        None
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let cfg_home = resolve_xdg_dir("XDG_CONFIG_HOME", ".config")?;
        let data_home = resolve_xdg_dir("XDG_DATA_HOME", ".local/share");

        let candidates = vec![
            (cfg_home.join("ghostty/config"), ProbeParser::Ghostty),
            (cfg_home.join("kitty/kitty.conf"), ProbeParser::Kitty),
            (
                cfg_home.join("alacritty/alacritty.toml"),
                ProbeParser::Alacritty,
            ),
        ];
        if let Some(font) = probe_candidates_by_newest_mtime(candidates) {
            return Some(font);
        }

        if let Some(ref data_dir) = data_home
            && let Some(rc_text) = read_config_bounded(&cfg_home.join("konsolerc"))
            && let Some(profile_name) = parse_konsolerc_default_profile(&rc_text)
        {
            let profile_path = data_dir.join("konsole").join(profile_name);
            if let Some(profile_text) = read_config_bounded(&profile_path)
                && let Some(font) = parse_konsole_font(&profile_text)
            {
                return Some(font);
            }
        }

        let vscode = cfg_home.join("Code/User/settings.json");
        if let Some(text) = read_config_bounded(&vscode)
            && let Some(font) = parse_vscode_terminal_font(&text)
        {
            return Some(font);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_jsonc_preserves_strings_and_strips_comments_and_trailing_commas() {
        let input = "\u{feff}{\n  // line comment\n  \"url\": \"https://example.com/*not-comment*/, }\",\n  \"escaped\": \"foo\\\"//bar\\\\\",\n  /* multi\n     line */\n  \"arr\": [1, 2, /* c */ ],\n  \"obj\": { \"k\": \"v\", },\n}";
        let cleaned = strip_jsonc(input);
        let parsed: serde_json::Value = serde_json::from_str(&cleaned).expect("valid json");
        assert_eq!(parsed["url"], "https://example.com/*not-comment*/, }");
        assert_eq!(parsed["escaped"], "foo\"//bar\\");
        assert_eq!(parsed["arr"], serde_json::json!([1, 2]));
        assert_eq!(parsed["obj"]["k"], "v");
    }

    #[test]
    fn sanitize_terminal_font_list_filters_generics_injections_and_dedups() {
        assert_eq!(
            sanitize_terminal_font_list(" 'Maple Mono NF CN' , \"maple mono nf cn\", monospace, JetBrains Mono, Fira+Code_1.0 "),
            Some("Maple Mono NF CN, JetBrains Mono, Fira+Code_1.0".to_string())
        );
        assert_eq!(
            sanitize_terminal_font_list("monospace, sans-serif, serif, ui-monospace, system-ui, cursive, fantasy, inherit, initial, unset"),
            None
        );
        assert_eq!(
            sanitize_terminal_font_list("Bad; font-size: 99px, url(http://x), Foo\\Bar, <script>, A\nB, \"Unmatched, M\"id"),
            None
        );
        assert_eq!(
            sanitize_terminal_font_list("更纱黑体 Mono SC, M+ 1m, 0xProto"),
            Some("更纱黑体 Mono SC, M+ 1m, 0xProto".to_string())
        );
        // Caps family length <= 128 and list length <= 8
        let overlong = "A".repeat(129);
        assert_eq!(sanitize_terminal_font_list(&overlong), None);
        let exact = "A".repeat(128);
        assert_eq!(sanitize_terminal_font_list(&exact), Some(exact));
        let many = (1..=12).map(|i| format!("Font{i}")).collect::<Vec<_>>().join(", ");
        assert_eq!(
            sanitize_terminal_font_list(&many),
            Some("Font1, Font2, Font3, Font4, Font5, Font6, Font7, Font8".to_string())
        );
    }

    #[test]
    fn windows_terminal_parser_handles_default_profile_legacy_and_defaults_fallback() {
        let modern = r#"{
            // comment
            "defaultProfile": "{61C54BBD-C2C6-5271-96E7-009A87FF44BF}",
            "profiles": {
                "defaults": { "font": { "face": "Cascadia Mono" } },
                "list": [
                    { "guid": "{61c54bbd-c2c6-5271-96e7-009a87ff44bf}", "font": { "face": "Maple Mono NF CN" }, },
                ],
            },
        }"#;
        assert_eq!(
            parse_windows_terminal_font(modern),
            Some("Maple Mono NF CN".to_string())
        );

        let fallback = r#"{
            "defaultProfile": "{aaa}",
            "profiles": {
                "defaults": { "fontFace": "Cascadia Code" },
                "list": [{ "guid": "{aaa}" }]
            }
        }"#;
        assert_eq!(
            parse_windows_terminal_font(fallback),
            Some("Cascadia Code".to_string())
        );

        let legacy_array = r#"{
            "defaultProfile": "{bbb}",
            "profiles": [
                { "guid": "{bbb}", "fontFace": "JetBrains Mono" }
            ]
        }"#;
        assert_eq!(
            parse_windows_terminal_font(legacy_array),
            Some("JetBrains Mono".to_string())
        );
    }

    #[test]
    fn vscode_ghostty_kitty_alacritty_konsole_iterm2_parsers_work() {
        assert_eq!(
            parse_vscode_terminal_font(r#"{ /* c */ "terminal.integrated.fontFamily": "'Maple Mono NF CN', monospace", }"#),
            Some("Maple Mono NF CN".to_string())
        );

        let ghostty = "# comment\nfont-family = Maple Mono NF CN # inline\nfont-family-bold = Ignored Bold\nfont-family = Symbols Nerd Font Mono\n";
        assert_eq!(
            parse_ghostty_font(ghostty),
            Some("Maple Mono NF CN, Symbols Nerd Font Mono".to_string())
        );

        let kitty_spec = "# comment\nfont_family auto\nfont_family family=\"Maple Mono NF CN\" style=Regular\n";
        assert_eq!(
            parse_kitty_font(kitty_spec),
            Some("Maple Mono NF CN".to_string())
        );
        assert_eq!(
            parse_kitty_font("font_family family=FiraCode style=Regular\n"),
            Some("FiraCode".to_string())
        );
        assert_eq!(parse_kitty_font("font_family auto\n"), None);

        let alacritty = "[font]\nfamily = \"Fallback Mono\"\n[font.normal]\nfamily = \"Maple Mono NF CN\"\n";
        assert_eq!(
            parse_alacritty_font(alacritty),
            Some("Maple Mono NF CN".to_string())
        );
        assert_eq!(
            parse_alacritty_font("[font]\nfamily = \"Fallback Mono\"\n"),
            Some("Fallback Mono".to_string())
        );

        let konsolerc = "[Desktop Entry]\nDefaultProfile=Dev.profile\n";
        assert_eq!(
            parse_konsolerc_default_profile(konsolerc),
            Some("Dev.profile".to_string())
        );
        assert_eq!(
            parse_konsolerc_default_profile("[Desktop Entry]\nDefaultProfile=../evil.profile\n"),
            None
        );
        assert_eq!(
            parse_konsole_font("[Appearance]\nFont=Maple Mono NF CN,11,-1,5,50,0,0,0,0,0\n"),
            Some("Maple Mono NF CN".to_string())
        );

        let iterm_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0">
        <dict>
            <key>Default Bookmark Guid</key>
            <string>TARGET-GUID</string>
            <key>New Bookmarks</key>
            <array>
                <dict>
                    <key>Guid</key>
                    <string>OTHER-GUID</string>
                    <key>Normal Font</key>
                    <string>Monaco 12</string>
                </dict>
                <dict>
                    <key>Ansi 0 Color</key>
                    <dict><key>Guid</key><string>NESTED</string></dict>
                    <key>Guid</key>
                    <string>TARGET-GUID</string>
                    <key>Normal Font</key>
                    <string>MesloLGS-NF-Regular 13</string>
                </dict>
            </array>
        </dict>
        </plist>"#;
        assert_eq!(
            parse_iterm2_xml_plist_font(iterm_xml),
            Some("MesloLGS NF".to_string())
        );
        assert_eq!(parse_iterm2_xml_plist_font("bplist00\x01\x02"), None);
    }

    #[test]
    fn bounded_read_rejects_oversized_files() {
        let dir = std::env::temp_dir().join(format!(
            "apogee-term-font-bound-{}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&dir);
        let big = dir.join("huge.json");
        let ok = dir.join("small.json");
        fs::write(&big, vec![b' '; MAX_CONFIG_FILE_BYTES + 1]).expect("write big");
        fs::write(&ok, r#"{"terminal.integrated.fontFamily":"Maple Mono"}"#).expect("write ok");
        assert!(read_config_bounded(&big).is_none());
        assert!(read_config_bounded(&ok).is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn live_probe_runs_without_panic() {
        let probed = probe_system_terminal_font();
        eprintln!("probe_system_terminal_font() => {probed:?}");
        if let Some(ref font) = probed {
            assert_eq!(sanitize_terminal_font_list(font).as_deref(), Some(font.as_str()));
        }
    }
}
