#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserUrlEvent {
    pub app_bundle_id: String,
    pub url: String,
    pub title: Option<String>,
}

pub fn snapshot_current_url() -> Result<Option<BrowserUrlEvent>, String> {
    if !cfg!(target_os = "macos") {
        return Ok(None);
    }

    for browser in supported_browsers() {
        match run_browser_url_script(browser) {
            Ok(Some(event)) => return Ok(Some(event)),
            Ok(None) => continue,
            Err(_) => continue,
        }
    }

    Ok(None)
}

struct SupportedBrowser {
    app_name: &'static str,
    bundle_id: &'static str,
    script: &'static str,
}

fn supported_browsers() -> Vec<SupportedBrowser> {
    vec![
        SupportedBrowser {
            app_name: "Safari",
            bundle_id: "com.apple.Safari",
            script: r#"if application "Safari" is running then
  tell application "Safari"
    if (count of windows) is greater than 0 then
      set currentUrl to URL of current tab of front window
      set currentTitle to name of current tab of front window
      return currentUrl & linefeed & currentTitle
    end if
  end tell
end if"#,
        },
        SupportedBrowser {
            app_name: "Google Chrome",
            bundle_id: "com.google.Chrome",
            script: r#"if application "Google Chrome" is running then
  tell application "Google Chrome"
    if (count of windows) is greater than 0 then
      set currentUrl to URL of active tab of front window
      set currentTitle to title of active tab of front window
      return currentUrl & linefeed & currentTitle
    end if
  end tell
end if"#,
        },
    ]
}

fn run_browser_url_script(browser: SupportedBrowser) -> Result<Option<BrowserUrlEvent>, String> {
    let output = std::process::Command::new("osascript")
        .arg("-e")
        .arg(browser.script)
        .output()
        .map_err(|err| {
            format!(
                "无法通过 AppleScript 查询 {} 当前标签 URL：{err}",
                browser.app_name
            )
        })?;

    if !output.status.success() {
        return Err(format!(
            "{} 当前标签 URL 采样失败：{}",
            browser.app_name,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut lines = stdout.lines();
    let url = lines.next().unwrap_or_default().trim();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Ok(None);
    }
    let title = lines
        .next()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string);

    Ok(Some(BrowserUrlEvent {
        app_bundle_id: browser.bundle_id.to_string(),
        url: url.to_string(),
        title,
    }))
}
