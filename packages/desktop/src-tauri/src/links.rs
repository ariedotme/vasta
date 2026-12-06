// Which links the app opens in another app. The types come from the same file the web app and the
// server use (packages/editor-schema/src/link-schemes.json), read at compile time, so there is
// nothing to keep in sync.
use std::sync::OnceLock;

/// What the app does with a link that is not a page of the server.
#[derive(Debug, PartialEq)]
pub enum LinkAction {
    /// Open it in the app that handles it.
    Open,
    /// Ask first: a type the app did not open before and the user has not chosen to always open.
    Ask,
    /// Not a link type: do nothing.
    Refuse,
}

/// Opened without asking, as before the list was shared.
const OPENED_ALWAYS: [&str; 4] = ["http", "https", "mailto", "tel"];

fn schemes() -> &'static [String] {
    static SCHEMES: OnceLock<Vec<String>> = OnceLock::new();
    SCHEMES.get_or_init(|| serde_json::from_str(include_str!("../../../editor-schema/src/link-schemes.json")).expect("link-schemes.json is a list of strings"))
}

/// What to do with a link of this scheme (lowercase, as `Url::scheme` gives it); `always` holds the types the user chose to always open.
pub fn link_action(scheme: &str, always: &[String]) -> LinkAction {
    if !schemes().iter().any(|s| s == scheme) {
        LinkAction::Refuse
    } else if OPENED_ALWAYS.contains(&scheme) || always.iter().any(|s| s == scheme) {
        LinkAction::Open
    } else {
        LinkAction::Ask
    }
}

/// A long address cut short, to keep the question on one screen.
pub fn shorten(url: &str) -> String {
    const MAX: usize = 120;
    if url.chars().count() <= MAX {
        return url.to_string();
    }
    format!("{}…", url.chars().take(MAX).collect::<String>())
}

#[cfg(test)]
mod tests {
    use super::{link_action, schemes, shorten, LinkAction};

    #[test]
    fn the_shared_list_is_read() {
        assert!(schemes().len() >= 11);
        assert!(schemes().iter().all(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "+.-".contains(c))));
    }

    #[test]
    fn script_and_file_types_are_refused() {
        for scheme in ["javascript", "data", "vbscript", "file", "re", "messages", "xmessage", ""] {
            assert_eq!(link_action(scheme, &[]), LinkAction::Refuse, "{scheme}");
            assert_eq!(link_action(scheme, &[scheme.to_string()]), LinkAction::Refuse, "{scheme} even when saved");
        }
    }

    #[test]
    fn web_mail_and_phone_links_open_without_asking() {
        for scheme in ["http", "https", "mailto", "tel"] {
            assert_eq!(link_action(scheme, &[]), LinkAction::Open, "{scheme}");
        }
    }

    #[test]
    fn other_listed_types_ask_until_saved() {
        for scheme in ["message", "ftp", "sms", "callto", "xmpp", "cid", "ftps"] {
            assert_eq!(link_action(scheme, &[]), LinkAction::Ask, "{scheme}");
            assert_eq!(link_action(scheme, &["tel".to_string()]), LinkAction::Ask, "{scheme}");
            assert_eq!(link_action(scheme, &[scheme.to_string()]), LinkAction::Open, "{scheme}");
        }
    }

    #[test]
    fn long_addresses_are_shortened() {
        assert_eq!(shorten("message://%3Cabc@x%3E"), "message://%3Cabc@x%3E");
        let long = format!("message://{}", "a".repeat(300));
        assert_eq!(shorten(&long).chars().count(), 121);
    }
}
