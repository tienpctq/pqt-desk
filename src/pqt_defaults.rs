use hbb_common::config::Config;
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};

pub const DISPLAY_APP_NAME: &str = "PQT Desk";
pub const DEFAULT_RENDEZVOUS_SERVER: &str = "remote.pctq.id.vn:25782";
pub const DEFAULT_RELAY_SERVER: &str = "remote.pctq.id.vn:26536";
pub const DEFAULT_API_SERVER: &str = "https://api-remote.pctq.id.vn";
pub const DEFAULT_PUBLIC_KEY: &str = "KzLlQCtYht8S5b+8qiL6ZPxUSvB2YzgkRihckPoU67w=";
const LEGACY_TYPO_PUBLIC_KEY: &str = "KzLlQCtYHt8S5b+8qiL6ZPxUSvB2YzgkRihckPoU67w=";

#[derive(Deserialize)]
struct ApiPeersOnlineResp {
    #[serde(default)]
    onlines: Vec<String>,
    #[serde(default)]
    offlines: Vec<String>,
}

pub fn ensure_server_defaults() {
    let pairs = [
        ("custom-rendezvous-server", DEFAULT_RENDEZVOUS_SERVER),
        ("relay-server", DEFAULT_RELAY_SERVER),
        ("api-server", DEFAULT_API_SERVER),
        ("key", DEFAULT_PUBLIC_KEY),
    ];
    for (key, value) in pairs {
        if value.is_empty() {
            continue;
        }
        let current = Config::get_option(key);
        let trimmed = current.trim();
        if trimmed.is_empty() || (key == "key" && trimmed == LEGACY_TYPO_PUBLIC_KEY) {
            Config::set_option(key.to_owned(), value.to_owned());
        }
    }
}

pub async fn query_online_states_via_api(ids: &[String]) -> Option<(Vec<String>, Vec<String>)> {
    if ids.is_empty() {
        return Some((Vec::new(), Vec::new()));
    }
    let api_server = crate::ui_interface::get_api_server();
    if api_server.is_empty() || crate::is_public(&api_server) {
        return None;
    }
    let url = format!("{}/api/peers/online", api_server.trim_end_matches('/'));
    let body = serde_json::json!({ "ids": ids }).to_string();
    let (status, resp_body) =
        crate::post_request_with_status(url, body, "Content-Type: application/json")
            .await
            .ok()?;
    if status != 200 {
        return None;
    }
    let parsed: ApiPeersOnlineResp = serde_json::from_str(&resp_body).ok()?;
    Some((parsed.onlines, parsed.offlines))
}

pub fn should_strip_rendezvous_token(rendezvous_server: &str) -> bool {
    !DEFAULT_RENDEZVOUS_SERVER.is_empty()
        && rendezvous_server.eq_ignore_ascii_case(DEFAULT_RENDEZVOUS_SERVER)
}

pub const OPTION_AUTO_ACCEPT_VOICE_CALL: &str = "allow-auto-accept-voice-call";
pub const MIC_MUTE_SENTINEL: &str = "__pqt_mic_mute__";
pub const MIC_UNMUTE_SENTINEL: &str = "__pqt_mic_unmute__";

static CLIENT_VOICE_CALL_MUTED: AtomicBool = AtomicBool::new(false);

pub fn is_client_voice_call_muted() -> bool {
    CLIENT_VOICE_CALL_MUTED.load(Ordering::Relaxed)
}

pub fn set_client_voice_call_muted(muted: bool) {
    CLIENT_VOICE_CALL_MUTED.store(muted, Ordering::Relaxed);
}

#[cfg(windows)]
pub fn notify_voice_call_active() {
    std::thread::spawn(|| {
        use tauri_winrt_notification::{Duration, Sound, Toast};
        let _ = Toast::new(Toast::POWERSHELL_APP_ID)
            .title(DISPLAY_APP_NAME)
            .text1("Đang đàm thoại 2 chiều (micro đang bật)")
            .sound(Some(Sound::Default))
            .duration(Duration::Short)
            .show();
    });
}

pub fn allow_auto_accept_voice_call() -> bool {
    hbb_common::config::option2bool(
        OPTION_AUTO_ACCEPT_VOICE_CALL,
        &Config::get_option(OPTION_AUTO_ACCEPT_VOICE_CALL),
    )
}

pub fn hide_cm() -> bool {
    use hbb_common::password_security::{approve_mode, permanent_enabled, ApproveMode};
    approve_mode() != ApproveMode::Click
        && permanent_enabled()
        && hbb_common::config::option2bool("allow-hide-cm", &Config::get_option("allow-hide-cm"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn built_in_defaults_are_valid() {
        assert!(!DEFAULT_RENDEZVOUS_SERVER.is_empty());
        assert!(!DEFAULT_RELAY_SERVER.is_empty());
        assert!(DEFAULT_API_SERVER.starts_with("https://"));
        assert!(!DEFAULT_PUBLIC_KEY.is_empty());
        assert!(should_strip_rendezvous_token(DEFAULT_RENDEZVOUS_SERVER));
        assert!(!should_strip_rendezvous_token("pro.example.com:21116"));
    }
}
