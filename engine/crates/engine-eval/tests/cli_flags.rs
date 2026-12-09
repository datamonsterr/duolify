use std::process::Command;

fn run(command: &str, flag: &str) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_duolify-eval"))
        .args([command, flag])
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
