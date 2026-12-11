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
const NAMESPACES: [&str; 2] = ["http://www.w3.org/2000/svg", "http://www.w3.org/1999/xlink"];

/// Removes `xmlns` and `xmlns:*` attributes whose quoted value is exactly one of `NAMESPACES`,
/// inside tags only, so the URL scan still sees the same URIs in text, href, src, style or url().
fn without_namespace_declarations(html: &str) -> String {
    let tag = Regex::new(r"(?i)<[a-z][a-z0-9-]*\b[^<>]*>").unwrap();
    tag.replace_all(html, |c: &regex::Captures| {
        strip_declarations(&c[0]).unwrap_or_else(|| c[0].to_owned())
    })
    .into_owned()
}

/// `tag` without its namespace declarations: real attributes, separated by whitespace, whose
/// value opens and closes with the same quote. Text inside another attribute's value is kept.
/// `None` when a quote is unterminated or stray, so the scan keeps every byte of the tag.
fn strip_declarations(tag: &str) -> Option<String> {
    let delim = |c: char| c.is_ascii_whitespace() || matches!(c, '=' | '>' | '/' | '"' | '\'');
    let body = tag.strip_suffix('>')?;
    let name_end = body[1..].find(delim).map_or(body.len(), |i| i + 1);
    let mut out = body[..name_end].to_owned();
    let mut rest = &body[name_end..];
    while !rest.is_empty() {
        let attr = rest.trim_start();
        let gap = rest.len() - attr.len();
        if let Some(after) = attr.strip_prefix('/') {
            out.push_str(&rest[..=gap]);
            rest = after;
            continue;
        }
        let name_len = attr.find(delim).unwrap_or(attr.len());
        if name_len == 0 {
            return None;
        }
        let mut after = &attr[name_len..];
        let mut quoted = None;
        if let Some(value) = after.trim_start().strip_prefix('=') {
            let value = value.trim_start();
            after = match value.chars().next() {
                Some(q @ ('"' | '\'')) => {
                    let close = value[1..].find(q)? + 1;
                    quoted = Some(&value[1..close]);
                    &value[close + 1..]
                }
                _ => {
                    &value[value
                        .find(|c: char| c.is_ascii_whitespace())
                        .unwrap_or(value.len())..]
                }
            };
        }
        let name = attr[..name_len].to_ascii_lowercase();
        let declares = name == "xmlns"
            || name.strip_prefix("xmlns:").is_some_and(|p| {
                p.starts_with(|c: char| c.is_ascii_alphabetic())
                    && p.chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '-'))
            });
        if !(declares && gap > 0 && quoted.is_some_and(|v| NAMESPACES.contains(&v))) {
            out.push_str(&rest[..rest.len() - after.len()]);
        }
        rest = after;
    }
    out.push('>');
    Some(out)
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

/// A `span`, `b` or `em` marked `data-literal` that holds nothing but decimal character
/// references. A parser can only read its content as text.
const LITERAL_TEXT: &str = r"<span data-literal>(?:&#[0-9]{1,7};)*</span>|<b data-literal>(?:&#[0-9]{1,7};)*</b>|<em data-literal>(?:&#[0-9]{1,7};)*</em>";

/// `validate` for HTML written by a trusted compiler, never for model-written HTML. Text
/// shown exactly as typed, such as a code listing, may be spelled as decimal references
/// inside `data-literal` elements. Everything else passes the same checks.
pub fn validate_compiled(html: &str, allow_hosts: &[&str]) -> Result<(), &'static str> {
    if html.len() > MAX_BYTES {
        return Err("slide exceeds size limit");
    }
    let literal = Regex::new(LITERAL_TEXT).unwrap();
    validate(&literal.replace_all(html, ""), allow_hosts)
}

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
    use super::{url_match, validate, validate_compiled};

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
    fn only_a_properly_quoted_real_xmlns_attribute_is_a_declaration() {
        let bad = [
            // Unquoted value.
            r#"<div id="root"><svg xmlns=http://www.w3.org/2000/svg><rect/></svg></div>"#,
            // Mismatched quotes.
            r#"<div id="root"><svg xmlns="http://www.w3.org/2000/svg'><rect/></svg></div>"#,
            r#"<div id="root"><svg xmlns='http://www.w3.org/2000/svg"><rect/></svg></div>"#,
            // Declaration text inside another attribute's quoted value.
            r#"<div id="root" title="x xmlns='http://www.w3.org/2000/svg'">x</div>"#,
            r#"<div id="root"><svg data-x='a xmlns="http://www.w3.org/1999/xlink"' xmlns="http://www.w3.org/2000/svg"><rect/></svg></div>"#,
            // The same trick next to an external URL.
            r#"<div id="root" title="x xmlns='http://www.w3.org/2000/svg'" data-u="//evil.example/a">x</div>"#,
            r#"<div id="root"><a title="see xmlns='http://www.w3.org/2000/svg'" href="https://evil.example/x">x</a></div>"#,
            // A declaration glued to the previous attribute is not a separate attribute.
            r#"<div id="root"><svg viewBox="0 0 1 1"xmlns="http://www.w3.org/2000/svg"><rect/></svg></div>"#,
            // An unterminated quote keeps the whole tag in the scan.
            r#"<div id="root"><svg title="a xmlns="http://www.w3.org/2000/svg"><rect/></svg></div>"#,
        ];
        for html in bad {
            assert_eq!(
                validate(html, &[]),
                Err("external URL is not allowed"),
                "{html}"
            );
            assert!(url_match(html).is_some(), "{html}");
        }
        let ok = [
            r#"<div id="root"><svg title="xmlns" xmlns="http://www.w3.org/2000/svg"><rect/></svg></div>"#,
            r#"<div id="root"><svg data-x='a "b" c' xmlns:xlink = 'http://www.w3.org/1999/xlink' xmlns="http://www.w3.org/2000/svg" /></div>"#,
        ];
        for html in ok {
            assert_eq!(validate(html, &[]), Ok(()), "{html}");
        }
    }

    #[test]
    fn compiled_slides_may_spell_literal_text_as_decimal_references() {
        // "\ //x <a" as the Studio compiler writes it.
        let literal = r#"<div id="root"><code><span data-literal>&#92;&#32;&#47;&#47;&#120;&#32;&#60;&#97;</span><b data-literal>&#105;</b><em data-literal></em></code></div>"#;
        assert!(validate(literal, &[]).is_err(), "model HTML stays strict");
        assert_eq!(validate_compiled(literal, &[]), Ok(()));
        for bad in [
            // References outside a literal element.
            r#"<div id="root">&#60;</div>"#,
            r#"<div id="root"><span>&#60;</span></div>"#,
            // Anything but decimal references inside one.
            r#"<div id="root"><span data-literal>&#60;<img src="//evil.example/a"></span></div>"#,
            r#"<div id="root"><span data-literal>&#x3c;</span></div>"#,
            r#"<div id="root"><span data-literal>&lt;</span></div>"#,
            r#"<div id="root"><span data-literal>fetch('/a')</span></div>"#,
            r#"<div id="root"><span data-literal>&#60;</b></div>"#,
            r#"<div id="root"><a data-literal>&#60;</a></div>"#,
            r#"<div id="root"><script data-literal>&#60;</script></div>"#,
            // The rest of the Slide is checked as usual.
            r#"<div id="root"><span data-literal>&#60;</span><img src="https://evil.example/a"></div>"#,
        ] {
            assert!(validate_compiled(bad, &[]).is_err(), "{bad}");
        }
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
