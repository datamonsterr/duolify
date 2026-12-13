use std::process::Command;

fn eval_binary() -> std::path::PathBuf {
    // The compile-time CARGO_BIN_EXE path points into the archive-creation
    // checkout and is stale when nextest runs the archived test on another
    // worker. Find the binary relative to the runtime test executable/workspace.
    let test_exe = std::env::current_exe().expect("resolve test executable path");
    let current_dir = std::env::current_dir().expect("resolve test working directory");
    for base in test_exe.ancestors().chain(current_dir.ancestors()) {
        for relative in [
            std::path::Path::new("duolify-eval"),
            std::path::Path::new("target/debug/duolify-eval"),
            std::path::Path::new("target/debug/deps/duolify-eval"),
        ] {
            let candidate = base.join(relative);
            if candidate.is_file() {
                return candidate;
            }
        }
    }

    panic!("could not locate duolify-eval from {}", test_exe.display());
}

fn run(command: &str, flag: &str) -> std::process::Output {
    run_args(command, &[flag])
}

fn run_args(command: &str, flags: &[&str]) -> std::process::Output {
    Command::new(eval_binary())
        .arg(command)
        .args(flags)
        .output()
        .expect("run duolify-eval")
}

#[test]
fn planner_ab_help_and_unknown_flags_are_handled_before_io() {
    let help = run("planner-ab", "--help");
    assert!(help.status.success());
    assert!(String::from_utf8_lossy(&help.stdout).contains("usage: duolify-eval planner-ab"));

    let unknown = run("planner-ab", "--no-such-flag");
    assert!(!unknown.status.success());
    let stderr = String::from_utf8_lossy(&unknown.stderr);
    assert!(stderr.contains("unknown flag: --no-such-flag"), "{stderr}");
    assert!(
        stderr.contains("usage: duolify-eval planner-ab"),
        "{stderr}"
    );
}

#[test]
fn planner_ab_rejects_unknown_flags_after_help() {
    let output = run_args("planner-ab", &["--help", "--no-such-flag"]);
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("unknown flag: --no-such-flag"), "{stderr}");
    assert!(
        stderr.contains("usage: duolify-eval planner-ab"),
        "{stderr}"
    );
}

#[test]
fn quality_sample_help_and_unknown_flags_are_handled_before_io() {
    let help = run("quality-sample", "--help");
    assert!(help.status.success());
    assert!(String::from_utf8_lossy(&help.stdout).contains("usage: duolify-eval quality-sample"));

    let unknown = run("quality-sample", "--no-such-flag");
    assert!(!unknown.status.success());
    let stderr = String::from_utf8_lossy(&unknown.stderr);
    assert!(stderr.contains("unknown flag: --no-such-flag"), "{stderr}");
    assert!(
        stderr.contains("usage: duolify-eval quality-sample"),
        "{stderr}"
    );
}

#[test]
fn quality_sample_rejects_unknown_flags_after_help() {
    let output = run_args("quality-sample", &["--help", "--no-such-flag"]);
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("unknown flag: --no-such-flag"), "{stderr}");
    assert!(
        stderr.contains("usage: duolify-eval quality-sample"),
        "{stderr}"
    );
}

#[test]
fn both_live_quality_clis_require_revision_before_reading_data() {
    for (command, args) in [
        (
            "planner-ab",
            vec!["--data", "/missing", "--out", "/missing"],
        ),
        (
            "quality-sample",
            vec!["--data", "/missing", "--out", "/missing"],
        ),
    ] {
        let output = run_args(command, &args);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(
            !output.status.success(),
            "{command} accepted missing revision"
        );
        assert!(stderr.contains("--revision <sha> required"), "{stderr}");
        assert!(
            !stderr.contains("No such file"),
            "read happened first: {stderr}"
        );
    }
}

#[test]
fn both_live_quality_clis_report_missing_flag_values() {
    for command in ["planner-ab", "quality-sample"] {
        let output = run_args(command, &["--data"]);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success());
        assert!(stderr.contains("missing value for --data"), "{stderr}");
    }
}
