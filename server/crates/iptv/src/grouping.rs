//! One title, several catalog entries (#137).
//!
//! Providers list the same film several times: other cuts, qualities, languages or dubs, often in
//! several categories. Every visible row gets a `group_key` (its title identity) and a
//! `group_rank` (0 = the version a card shows). Grouping is a view: the provider's rows, ids and
//! categories stay as they are.
//!
//! The identity, most trusted first:
//! 1. `tmdb:<id>`: the provider's (or Reel's matched) TMDB id;
//! 2. a row without one joins a TMDB group when exactly one TMDB id shares its normalized title
//!    and year (several ids there means a same-name remake in the same year, so it stays alone);
//! 3. `t:<normalized title>:<year>` for rows without any TMDB id;
//! 4. `id:<row id>` when the title has no year: same-name films are too common to merge on the
//!    name alone.
//!
//! Hidden rows (`missing`, or a second login's `duplicate`) don't take part.

use std::collections::{HashMap, HashSet};

use reel_core::vod_title;
use sqlx::SqlitePool;
use tracing::info;

use crate::Result;

/// The two catalog tables.
pub const TABLES: [(&str, &str); 2] = [("movie", "vod_movies"), ("series", "vod_series")];

/// One catalog row as grouping sees it.
#[derive(Debug, Clone)]
pub struct Entry {
    pub id: i64,
    /// The provider's name (`name_raw`), else the stored title.
    pub name: String,
    pub year: Option<i32>,
    pub tmdb_id: Option<i64>,
    pub has_poster: bool,
}

/// `(group_key, group_rank)` for every entry, in input order.
pub fn assign(entries: &[Entry]) -> Vec<(String, i64)> {
    let parsed: Vec<_> = entries.iter().map(|e| vod_title::parse(&e.name)).collect();
    let fallback: Vec<Option<String>> = entries
        .iter()
        .zip(&parsed)
        .map(|(e, p)| {
            let norm = p.normalized();
            let year = e.year.or(p.year)?;
            (!norm.is_empty()).then(|| format!("t:{norm}:{year}"))
        })
        .collect();
    // TMDB ids seen under each title + year.
    let mut ids_by_title: HashMap<&str, HashSet<i64>> = HashMap::new();
    for (e, f) in entries.iter().zip(&fallback) {
        if let (Some(id), Some(f)) = (e.tmdb_id, f) {
            ids_by_title.entry(f).or_default().insert(id);
        }
    }
    let keys: Vec<String> = entries
        .iter()
        .zip(&fallback)
        .map(|(e, f)| match (e.tmdb_id, f) {
            (Some(id), _) => format!("tmdb:{id}"),
            (None, Some(f)) => match ids_by_title.get(f.as_str()) {
                None => f.clone(),
                Some(ids) if ids.len() == 1 => format!("tmdb:{}", ids.iter().next().unwrap()),
                Some(_) => format!("id:{}", e.id),
            },
            (None, None) => format!("id:{}", e.id),
        })
        .collect();
    // Best version first: quality, a codec every client decodes, art, then the oldest row.
    let mut order: Vec<usize> = (0..entries.len()).collect();
    order.sort_by_key(|&i| {
        (
            std::cmp::Reverse(parsed[i].quality_rank()),
            parsed[i].codec_cost(),
            !entries[i].has_poster,
            entries[i].id,
        )
    });
    let mut next_rank: HashMap<&str, i64> = HashMap::new();
    let mut ranks = vec![0; entries.len()];
    for i in order {
        let r = next_rank.entry(keys[i].as_str()).or_default();
        ranks[i] = *r;
        *r += 1;
    }
    keys.into_iter().zip(ranks).collect()
}

/// What [`refresh`] changed.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct GroupReport {
    /// Rows whose key or rank changed.
    pub updated: u64,
    /// Rows that aren't the first version of their title (hidden from browsing).
    pub extra_versions: u64,
}

/// Recompute `group_key` / `group_rank` for both catalog tables. Writes only rows that changed.
pub async fn refresh(pool: &SqlitePool) -> Result<GroupReport> {
    let mut rep = GroupReport::default();
    for (_, table) in TABLES {
        type Row = (
            i64,
            String,
            Option<i32>,
            Option<i64>,
            bool,
            Option<String>,
            i64,
        );
        let rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT id, COALESCE(name_raw, title), year, tmdb_id, poster IS NOT NULL, group_key, group_rank \
             FROM {table} WHERE missing = 0 AND duplicate = 0"
        )))
        .fetch_all(pool)
        .await?;
        let entries: Vec<Entry> = rows
            .iter()
            .map(|r| Entry {
                id: r.0,
                name: r.1.clone(),
                year: r.2,
                tmdb_id: r.3,
                has_poster: r.4,
            })
            .collect();
        let assigned = assign(&entries);
        let mut tx = pool.begin().await?;
        for (row, (key, rank)) in rows.iter().zip(assigned) {
            if rank > 0 {
                rep.extra_versions += 1;
            }
            if row.5.as_deref() == Some(key.as_str()) && row.6 == rank {
                continue;
            }
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "UPDATE {table} SET group_key = ?, group_rank = ? WHERE id = ?"
            )))
            .bind(&key)
            .bind(rank)
            .bind(row.0)
            .execute(&mut *tx)
            .await?;
            rep.updated += 1;
        }
        tx.commit().await?;
    }
    if rep.updated > 0 {
        info!(?rep, "IPTV catalog versions regrouped");
    }
    Ok(rep)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(id: i64, name: &str, year: Option<i32>, tmdb: Option<i64>) -> Entry {
        Entry {
            id,
            name: name.into(),
            year,
            tmdb_id: tmdb,
            has_poster: true,
        }
    }

    /// A slice of a real-looking provider catalog: one film listed six ways, remakes sharing a
    /// name, cuts, and titles with nothing to go on.
    fn fixture() -> Vec<Entry> {
        vec![
            e(1, "EN - Dune Part Two (2024) 4K", None, Some(693134)),
            e(2, "MULTI | Dune: Part Two [HEVC]", Some(2024), None),
            e(3, "FR - Dune : Deuxième Partie (2024)", None, Some(693134)),
            e(4, "AR | Dune: Part Two (2024) FHD", None, None),
            e(5, "Dune Part Two (2024) SD", None, None),
            e(6, "[EN] Dune (2021) 4K", None, Some(438631)),
            e(7, "The Thing (1982)", None, None),
            e(8, "The Thing (1982) FHD", None, None),
            e(9, "The Thing (2011)", None, None),
            e(10, "AR | The Thing", None, None),
            e(11, "The Thing", None, None),
            e(12, "Blade Runner (1982) Director's Cut", None, None),
            e(13, "Blade Runner (1982) [Theatrical]", None, None),
            e(14, "Blade Runner 2049 (2017) 4K", None, None),
            // Two different 1988 films called "Twins": an untagged copy can't pick one.
            e(15, "Twins (1988)", None, Some(9493)),
            e(16, "Twins (1988)", None, Some(77777)),
            e(17, "Twins (1988) HD", None, None),
        ]
    }

    #[test]
    fn groups_versions_and_never_merges_different_films() {
        let entries = fixture();
        let got = assign(&entries);
        let key = |id: i64| got[(id - 1) as usize].0.clone();
        let rank = |id: i64| got[(id - 1) as usize].1;

        // Six listings of Dune: Part Two in five languages and qualities: one title.
        for id in [1, 2, 3, 4, 5] {
            assert_eq!(key(id), "tmdb:693134", "row {id}");
        }
        // The 4K one is the card; SD is last.
        assert_eq!(rank(1), 0);
        assert_eq!(rank(5), 4);
        // Dune (2021) is another film.
        assert_eq!(key(6), "tmdb:438631");

        // Same name, same year: grouped; a remake (2011) or a yearless copy: not.
        assert_eq!(key(7), key(8));
        assert_eq!((rank(8), rank(7)), (0, 1));
        assert_ne!(key(9), key(7));
        assert_eq!(key(10), "id:10");
        assert_eq!(key(11), "id:11");

        // Two cuts of one film group; the sequel with the name inside its title doesn't.
        assert_eq!(key(12), key(13));
        assert_ne!(key(14), key(12));

        // Ambiguous: two TMDB films share the name and year.
        assert_eq!(key(15), "tmdb:9493");
        assert_eq!(key(16), "tmdb:77777");
        assert_eq!(key(17), "id:17");

        let titles: HashSet<String> = got.iter().map(|g| g.0.clone()).collect();
        assert_eq!(titles.len(), 11);
    }

    #[test]
    fn prefers_a_codec_every_client_plays_at_equal_quality() {
        let got = assign(&[
            e(1, "Film (2020) 1080p [HEVC]", None, Some(1)),
            e(2, "Film (2020) 1080p", None, Some(1)),
        ]);
        assert_eq!((got[0].1, got[1].1), (1, 0));
    }
}
