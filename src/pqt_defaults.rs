use hbb_common::config::Config;

pub const DEFAULT_RENDEZVOUS_SERVER: &str = "remote.pctq.id.vn:25782";
pub const DEFAULT_RELAY_SERVER: &str = "remote.pctq.id.vn:26536";
pub const DEFAULT_API_SERVER: &str = "https://api-remote.pctq.id.vn";
pub const DEFAULT_PUBLIC_KEY: &str = "KzLlQCtYHt8S5b+8qiL6ZPxUSvB2YzgkRihckPoU67w=";

pub fn ensure_server_defaults() {
    let pairs = [
        ("custom-rendezvous-server", DEFAULT_RENDEZVOUS_SERVER),
        ("relay-server", DEFAULT_RELAY_SERVER),
        ("api-server", DEFAULT_API_SERVER),
        ("key", DEFAULT_PUBLIC_KEY),
    ];
    for (key, value) in pairs {
        if !value.is_empty() && Config::get_option(key).trim().is_empty() {
            Config::set_option(key.to_owned(), value.to_owned());
        }
    }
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
    }
}
