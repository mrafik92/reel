//! Migrations that already ran on real databases must keep their checksums: sqlx refuses to start
//! when an applied migration's checksum changes. That happens when someone edits an old migration,
//! or when a sqlx upgrade changes how checksums are computed (checked for 0.8 → 0.9 in #80).
//! `applied_migrations.txt` comes from a `reel.db` created by an older binary.

#[test]
fn applied_migrations_keep_their_checksums() {
    let migrator = sqlx::migrate!("./migrations");
    let pinned = include_str!("applied_migrations.txt");
    let mut checked = 0;
    for line in pinned
        .lines()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
    {
        let (version, want) = line.split_once(' ').expect("`version checksum` per line");
        let version: i64 = version.parse().expect("numeric version");
        let m = migrator
            .iter()
            .find(|m| m.version == version)
            .unwrap_or_else(|| panic!("migration {version} was applied before but is gone"));
        let got: String = m.checksum.iter().map(|b| format!("{b:02X}")).collect();
        assert_eq!(got, want, "migration {version} ({}) changed", m.description);
        checked += 1;
    }
    assert!(checked >= 19, "only {checked} pinned migrations were read");
}
