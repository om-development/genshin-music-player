//! 文本归一化：用于标题 / 文件名 / 标签 / 歌单名的唯一性判断与搜索。

/// 去首尾空白、折叠连续空白、转小写（Unicode 感知，不同于 SQLite 仅 ASCII 的 LOWER）
pub fn normalize(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// 用户可见名称：去首尾空白并折叠连续空白，保留大小写
pub fn display_name(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 转成 `LIKE ... ESCAPE '\'` 的子串模式
pub fn like_pattern(term: &str) -> String {
    let mut pattern = String::with_capacity(term.len() + 2);
    pattern.push('%');
    for ch in normalize(term).chars() {
        if matches!(ch, '%' | '_' | '\\') {
            pattern.push('\\');
        }
        pattern.push(ch);
    }
    pattern.push('%');
    pattern
}

/// 名称校验：非空、不超过 `max_chars` 个字符、不含控制字符。返回整理后的显示名。
pub fn validated_name(
    text: &str,
    what: &str,
    max_chars: usize,
) -> Result<String, super::error::LibraryError> {
    let name = display_name(text);
    if name.is_empty() {
        return Err(super::error::LibraryError::Invalid(format!(
            "{what} cannot be empty"
        )));
    }
    if name.chars().count() > max_chars {
        return Err(super::error::LibraryError::Invalid(format!(
            "{what} cannot be longer than {max_chars} characters"
        )));
    }
    if name.chars().any(char::is_control) {
        return Err(super::error::LibraryError::Invalid(format!(
            "{what} contains control characters"
        )));
    }
    Ok(name)
}
