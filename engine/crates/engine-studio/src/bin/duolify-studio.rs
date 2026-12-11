use std::{env, fs, path::Path, process::ExitCode};

use anyhow::{Context, Result, bail, ensure};
use engine_studio::{
    DEFAULT_ASSET_ORIGIN, Registry, StudioCast, compile_with_cast_and_asset_origin,
};

const USAGE: &str = "Usage: duolify-studio compile <course.duo.json> --out <dir> [--asset-origin <url>] [--cast <pinned-cast.json>]";

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<bool> {
    let mut args = env::args_os().skip(1);
    let command = args.next();
    if command
        .as_deref()
        .is_some_and(|arg| arg == "--help" || arg == "-h")
    {
        println!("{USAGE}");
        return Ok(true);
    }
    ensure!(command.is_some_and(|arg| arg == "compile"), "{USAGE}");
    let course = args.next().context(USAGE)?;
    let mut output = None;
    let mut origin = None;
    let mut cast_path = None;
    while let Some(flag) = args.next() {
        match flag.to_str() {
            Some("--out") if output.is_none() => output = Some(args.next().context(USAGE)?),
            Some("--cast") if cast_path.is_none() => cast_path = Some(args.next().context(USAGE)?),
            Some("--asset-origin") if origin.is_none() => {
                origin = Some(
                    args.next()
                        .context(USAGE)?
                        .into_string()
                        .map_err(|_| anyhow::anyhow!("Asset origin must be Unicode"))?,
                );
            }
            _ => bail!("{USAGE}"),
        }
    }
    let output = output.context(USAGE)?;
    let course = Path::new(&course);
    let raw = fs::read(course).with_context(|| format!("Read {}", course.display()))?;
    let document =
        serde_json::from_slice(&raw).with_context(|| format!("Parse {}", course.display()))?;
    let cast: StudioCast = if let Some(path) = cast_path.as_deref().map(Path::new) {
        let raw = fs::read(path).with_context(|| format!("Read {}", path.display()))?;
        serde_json::from_slice(&raw).with_context(|| format!("Parse {}", path.display()))?
    } else {
        StudioCast::new()
    };
    // Run time first so a relocated test archive finds the registry; compile-time path otherwise.
    let root = std::path::PathBuf::from(
        std::env::var_os("CARGO_MANIFEST_DIR").unwrap_or_else(|| env!("CARGO_MANIFEST_DIR").into()),
    )
    .join("../../..");
    let tokens = serde_json::from_str(include_str!("../../../../../docs/design/tokens.json"))?;
    let registry = Registry::load(&root.join("engine/studio/registry"), &tokens)?;
    let bundle = match compile_with_cast_and_asset_origin(
        &document,
        &registry,
        &cast,
        origin.as_deref().unwrap_or(DEFAULT_ASSET_ORIGIN),
    ) {
        Ok(bundle) => bundle,
        Err(error) => {
            eprintln!("{}", serde_json::to_string_pretty(&error)?);
            return Ok(false);
        }
    };
    bundle.write_to(Path::new(&output))?;
    Ok(true)
}
