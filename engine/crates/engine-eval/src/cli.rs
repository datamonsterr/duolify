use anyhow::{Result, bail};

/// Validate command flags before handling help or starting any I/O.
pub fn check_flags(args: &[String], valued: &[&str], usage: &str) -> Result<bool> {
    let mut help = false;
    let mut i = 2;
    while let Some(flag) = args.get(i).map(String::as_str) {
        if flag == "--help" || flag == "-h" {
            help = true;
            i += 1;
        } else if valued.contains(&flag) {
            if args.get(i + 1).is_none_or(|value| value.starts_with('-')) {
                bail!("missing value for {flag}\n{usage}");
            }
            i += 2;
        } else {
            bail!("unknown flag: {flag}\n{usage}");
        }
    }
    Ok(help)
}
