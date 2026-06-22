#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardEvent {
    pub content_type: String,
    pub summary: String,
    pub contains_secret: bool,
}

pub fn snapshot_clipboard_summary() -> Result<Option<ClipboardEvent>, String> {
    if !cfg!(target_os = "macos") {
        return Ok(None);
    }

    let output = std::process::Command::new("pbpaste")
        .output()
        .map_err(|err| format!("无法读取剪贴板摘要：{err}"))?;
    if !output.status.success() {
        return Err(format!(
            "剪贴板摘要采样失败：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    let text = String::from_utf8_lossy(&output.stdout);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    let contains_secret = looks_secret(trimmed);
    Ok(Some(ClipboardEvent {
        content_type: "text".to_string(),
        summary: summarize_text(trimmed, contains_secret),
        contains_secret,
    }))
}

fn summarize_text(text: &str, contains_secret: bool) -> String {
    let char_count = text.chars().count();
    if contains_secret {
        return format!("剪贴板文本摘要：疑似敏感内容，已隐藏正文（{char_count} 字符）");
    }

    let preview: String = text.chars().take(80).collect();
    let suffix = if char_count > 80 { "..." } else { "" };
    format!("剪贴板文本摘要：{preview}{suffix}（{char_count} 字符）")
}

pub fn looks_secret(text: &str) -> bool {
    let lowered = text.to_ascii_lowercase();
    lowered.contains("api_key")
        || lowered.contains("apikey")
        || lowered.contains("token")
        || lowered.contains("secret")
        || lowered.contains("password")
        || lowered.contains("-----begin")
}
