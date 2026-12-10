use std::{env, fs, path::Path, process::ExitCode};

use anyhow::{Context, Result, bail, ensure};
use engine_studio::{
    CompiledCourse, DEFAULT_ASSET_ORIGIN, Registry, StudioCast, compile_with_cast_and_asset_origin,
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
    write_bundle(&bundle, Path::new(&output))?;
    Ok(true)
}

fn write_bundle(bundle: &CompiledCourse, output: &Path) -> Result<()> {
    let name = output.file_name().context("Output must name a directory")?;
    let parent = output
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    if output.exists() {
        ensure!(
            output.symlink_metadata()?.file_type().is_dir()
                && fs::read_dir(output)?.next().is_none(),
            "Output directory must be empty: {}",
            output.display()
        );
    }
    let mut staging_name = std::ffi::OsString::from(".");
    staging_name.push(name);
    staging_name.push(format!(".studio-{}", std::process::id()));
    let staging = parent.join(staging_name);
    fs::create_dir(&staging)?;
    let result = (|| -> Result<()> {
        for (key, contents) in &bundle.files {
            let path = staging.join(key);
            fs::create_dir_all(path.parent().expect("bundle file parent"))?;
            fs::write(&path, contents).with_context(|| format!("Write {}", path.display()))?;
        }
        fs::rename(&staging, output)
            .with_context(|| format!("Publish bundle directory {}", output.display()))
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(staging);
    }
    result
}
