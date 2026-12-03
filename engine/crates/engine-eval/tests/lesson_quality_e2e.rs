mod common;

use std::process::Command;

#[test]
fn offline_calibration_runs_and_reports_kappa() {
    let output = Command::new(common::eval_bin())
        .args(["judge-calibrate", "--mock"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        stdout.contains("R8") && stdout.contains("kappa"),
        "{stdout}"
    );
}
