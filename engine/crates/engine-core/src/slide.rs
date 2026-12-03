//! Conservative static checks; a sandbox and restrictive CSP are still required at playback.
use regex::Regex;
pub const MAX_BYTES: usize = 256 * 1024;
const DANGEROUS: &str = r"(?i)(?:&(?:#|[a-z]+;)|\\|\b(?:fetch|websocket|eventsource|xmlhttprequest|sendbeacon|importscripts)\b|@import|\b(?:ftp|wss?|data|javascript):|<\s*(?:iframe|object|embed|base)\b)";

/// The first text that trips the obfuscation and network check, for a repair message.
pub fn dangerous_match(html: &str) -> Option<String> {
    let stripped = Regex::new(r"(?s)<!--.*?-->").unwrap().replace_all(html, "");
    Regex::new(DANGEROUS)
        .unwrap()
        .find(&stripped)
        .map(|m| m.as_str().to_owned())
}

/// The SVG and XLink namespace names: identifiers a parser compares, never fetched.
const NAMESPACES: &str = r"http://www\.w3\.org/2000/svg|http://www\.w3\.org/1999/xlink";

/// Removes `xmlns` and `xmlns:*` attributes whose value is exactly one of `NAMESPACES`, inside
/// tags only, so the URL scan still sees the same URIs in text, href, src, style or url().
fn without_namespace_declarations(html: &str) -> String {
    let tag = Regex::new(r"(?i)<[a-z][a-z0-9-]*\b[^<>]*>").unwrap();
    let decl = Regex::new(&format!(
        r#"\s(?i:xmlns)(?::[A-Za-z][\w.-]*)?\s*=\s*(?:"(?:{NAMESPACES})"|'(?:{NAMESPACES})')"#
    ))
    .unwrap();
    tag.replace_all(html, |c: &regex::Captures| {
        decl.replace_all(&c[0], "").into_owned()
    })
    .into_owned()
}

/// The first URL the slide may not reference (comments ignored), with the reason.
fn url_violation(html: &str, allow_hosts: &[&str]) -> Option<(&'static str, String)> {
    let scanned = without_namespace_declarations(html);
    let urls = Regex::new(r#"(?i)(?:https?:)?//[^\s"'<>)}]+"#).unwrap();
    urls.find_iter(&scanned).find_map(|found| {
        let value = found.as_str();
        let normalized = if value.starts_with("//") {
            format!("https:{value}")
        } else {
            value.to_owned()
        };
        let Ok(url) = url::Url::parse(&normalized) else {
            return Some(("invalid URL", value.to_owned()));
        };
        (!url
            .host_str()
            .is_some_and(|host| allow_hosts.contains(&host))
            || !url.username().is_empty()
            || url.password().is_some())
        .then(|| ("external URL is not allowed", value.to_owned()))
    })
}

/// The first URL that fails the check with no allowed hosts, for a repair message.
pub fn url_match(html: &str) -> Option<String> {
    let stripped = Regex::new(r"(?s)<!--.*?-->").unwrap().replace_all(html, "");
    url_violation(&stripped, &[]).map(|(_, url)| url)
}

/// Elements whose content a browser reads as text until the closing tag.
const RAW_TEXT: [&str; 5] = ["textarea", "title", "noscript", "xmp", "noembed"];

pub fn validate(html: &str, allow_hosts: &[&str]) -> Result<(), &'static str> {
    if html.len() > MAX_BYTES {
        return Err("slide exceeds size limit");
    }
    let stripped = Regex::new(r"(?s)<!--.*?-->").unwrap().replace_all(html, "");
    let without_scripts = Regex::new(r"(?is)<script\b[^>]*>.*?</script\s*>")
        .unwrap()
        .replace_all(&stripped, "");
    let root =
        Regex::new(r#"(?i)<[a-z][a-z0-9-]*\b[^>]*\bid\s*=\s*(?:"root"|'root'|root(?:\s|>))"#)
            .unwrap();
    if !root.is_match(&without_scripts) {
        return Err("slide must contain a root element");
    }
    // A raw-text element left open makes a browser read the rest of the document as its text.
    let lower = stripped.to_ascii_lowercase();
    if lower.contains("<plaintext") {
        return Err("unclosed raw-text element is not allowed");
    }
    for tag in RAW_TEXT {
        if lower.matches(&format!("<{tag}")).count() > lower.matches(&format!("</{tag}")).count() {
            return Err("unclosed raw-text element is not allowed");
        }
    }
    // Reject obfuscation and dynamic network primitives rather than trying to interpret JS.
    let dangerous = Regex::new(DANGEROUS).unwrap();
    if dangerous.is_match(&stripped) {
        return Err("dynamic network or obfuscation is not allowed");
    }
    if let Some((error, _)) = url_violation(&stripped, allow_hosts) {
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{url_match, validate};

    #[test]
    fn svg_and_xlink_namespace_declarations_pass() {
        let ok = [
            r#"<div id="root"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect/></svg></div>"#,
            r#"<div id="root"><svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><rect/></svg></div>"#,
            r#"<div id="root"><svg xmlns='http://www.w3.org/2000/svg'><g XMLNS:x = "http://www.w3.org/1999/xlink"/></svg></div>"#,
        ];
        for html in ok {
            assert_eq!(validate(html, &[]), Ok(()), "{html}");
            assert_eq!(url_match(html), None, "{html}");
        }
    }

    #[test]
    fn namespace_uris_outside_xmlns_and_other_urls_still_fail() {
        let bad = [
            // The namespace URIs anywhere but an xmlns attribute value.
            r#"<div id="root"><a href="http://www.w3.org/2000/svg">x</a></div>"#,
            r#"<div id="root"><img src="http://www.w3.org/1999/xlink"></div>"#,
            r#"<div id="root" style="background:url(http://www.w3.org/2000/svg)">x</div>"#,
            r#"<div id="root"><svg xmlns="http://www.w3.org/2000/svg"><use xlink:href="http://www.w3.org/1999/xlink#a"/></svg></div>"#,
            r#"<div id="root"><p>see xmlns="http://www.w3.org/2000/svg"</p></div>"#,
            // Other hosts or near-miss values in xmlns.
            r#"<div id="root"><svg xmlns="http://evil.example/svg"><rect/></svg></div>"#,
            r#"<div id="root"><svg xmlns="https://www.w3.org/2000/svg"><rect/></svg></div>"#,
            r#"<div id="root"><svg xmlns="http://www.w3.org/2000/svg/x"><rect/></svg></div>"#,
            r#"<div id="root"><svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="//evil.example/a.svg#x"/></svg></div>"#,
            r#"<div id="root"><img src="https://cdn.example/a.png"></div>"#,
        ];
        for html in bad {
            assert_eq!(
                validate(html, &[]),
                Err("external URL is not allowed"),
                "{html}"
            );
            assert!(url_match(html).is_some(), "{html}");
        }
        assert_eq!(
            url_match(r#"<div id="root"><img src="https://cdn.example/a.png"></div>"#).as_deref(),
            Some("https://cdn.example/a.png")
        );
    }

    #[test]
    fn an_unclosed_raw_text_element_is_rejected() {
        for tag in ["textarea", "title", "noscript", "xmp", "noembed"] {
            let html = format!(r#"<div id="root"><{tag}>swallowed<p data-slot="a">x</p></div>"#);
            assert!(validate(&html, &[]).is_err(), "unclosed <{tag}>");
            let closed = format!(r#"<div id="root"><{tag}>kept</{tag}><p>x</p></div>"#);
            assert!(validate(&closed, &[]).is_ok(), "closed <{tag}>");
        }
        // plaintext never closes.
        assert!(validate(r#"<div id="root"><plaintext>x</div>"#, &[]).is_err());
        // An SVG title is closed and fine.
        assert!(
            validate(
                r#"<div id="root"><svg><title>Diagram</title><rect/></svg></div>"#,
                &[]
            )
            .is_ok()
        );
    }
}
